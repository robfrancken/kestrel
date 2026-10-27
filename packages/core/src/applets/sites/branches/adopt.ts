import { suiteError } from '@suite/contracts';

import type { ProjectRecord, SiteRecord } from '#core/store/types';
import { slugOf, uniqueSlug } from '../records';
import { SHA } from './git';
import { siteRootIn } from './names';
import { mainCheckout, type PlanDeps } from './plan-common';

// Adopting worktrees made elsewhere (sites Phase 3 plan §3.6): the worktrees `git worktree list --porcelain` names for
// the Project's repository, without the main checkout. Only a path git lists at that moment (its real path) can be
// adopted, and only once. The branch site is the user's (worktreeOwner 'user'): no database of {brand}'s, its own
// `.env` left as it is, the main site's recipe and approval key. {brand} never deletes such a worktree or drops its
// database (branches/site-plan.ts).

export interface ListedWorktree {
  path: string;
  /** The branch checked out there, without `refs/heads/`; null when detached. */
  branch: string | null;
  head: string;
  siteId: string | null;
}

type AdoptDeps = Pick<PlanDeps, 'store' | 'git' | 'realpath'>;

const MAX_WORKTREES = 100;

const realOrNull = (deps: AdoptDeps, file: string): Promise<string | null> =>
  deps.realpath(file).then(
    (real) => real,
    () => null,
  );

/** The Project's worktrees, as git lists them now, each with the branch site that runs it (or none). */
export async function listWorktrees(
  project: Pick<ProjectRecord, 'id' | 'rootPath'>,
  deps: AdoptDeps,
): Promise<ListedWorktree[]> {
  const { repository } = await mainCheckout(project, deps);
  if (repository === null) return [];
  const main = await realOrNull(deps, repository);
  const sites = await Promise.all(
    deps.store.sites
      .list()
      .filter((record) => record.projectId === project.id && record.branch !== null)
      .map(async (record) => ({ id: record.id, real: await realOrNull(deps, record.branch!.worktreePath) })),
  );
  const listed: ListedWorktree[] = [];
  for (const entry of await deps.git.worktrees(repository)) {
    const real = await realOrNull(deps, entry.path);
    if (real === null || real === main || entry.head === null || !SHA.test(entry.head)) continue;
    listed.push({
      path: real,
      branch: entry.branch?.replace(/^refs\/heads\//, '') ?? null,
      head: entry.head,
      siteId: sites.find((site) => site.real === real)?.id ?? null,
    });
  }
  return listed.slice(0, MAX_WORKTREES);
}

/** A branch site for a worktree git lists now that has none; INVALID_INPUT for anything else. */
export async function adoptWorktree(
  project: Pick<ProjectRecord, 'id' | 'rootPath'>,
  requested: string,
  deps: AdoptDeps,
): Promise<SiteRecord> {
  const real = await realOrNull(deps, requested);
  const entry =
    real === null ? undefined : (await listWorktrees(project, deps)).find((tree) => tree.path === real);
  if (entry === undefined)
    throw suiteError(
      'INVALID_INPUT',
      'Only a worktree git lists for this Project’s repository can be adopted',
    );
  if (entry.siteId !== null) throw suiteError('INVALID_INPUT', 'That worktree runs as a site already');
  const { main, mainRoot, repository } = await mainCheckout(project, deps);
  if (repository === null) throw suiteError('INVALID_INPUT', 'The Project’s folder is in no git repository');
  const name = entry.branch ?? `detached ${entry.head.slice(0, 7)}`;
  const slug = slugOf(name);
  const records = deps.store.sites.list();
  // One branch slug per Project, as a run's plan keeps it: the slug names the router host and the private ref.
  if (records.some((record) => record.projectId === project.id && record.branch?.slug === slug))
    throw suiteError('INVALID_INPUT', `A branch site of this Project already goes by ${slug}`);
  const record = deps.store.sites.insert({
    name,
    slug: uniqueSlug(slugOf(name), records),
    rootPath: siteRootIn(entry.path, await deps.realpath(repository), mainRoot),
    projectId: project.id,
    environmentKey: main?.environmentKey ?? null,
    phpSetting: main?.phpSetting ?? 'auto',
    processes: {},
    branch: {
      name,
      slug,
      ref: entry.branch === null ? entry.head : `refs/heads/${entry.branch}`,
      head: { sha: entry.head, subject: await deps.git.subject(entry.path, entry.head), fetchedAt: null },
      mainSiteId: main?.id ?? '',
      worktreePath: entry.path,
      database: null,
      run: null,
      worktreeOwner: 'user',
    },
  });
  // Without a main site the branch site is its own, as a run branch makes it.
  if (main === null)
    return deps.store.sites.update(record.id, { branch: { ...record.branch!, mainSiteId: record.id } });
  return record;
}
