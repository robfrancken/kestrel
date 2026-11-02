import path from 'node:path';

import {
  isUntrustedBranchRun,
  RemoteRefSchema,
  suiteError,
  type BranchPlanRequest,
  type BranchWarning,
} from '@suite/contracts';

import { approvalContext } from '../records';
import { recipeProcessLines } from '../recipe/approval';
import { readSitesSection } from '../recipe/section';
import { commitFacts, treePath } from './commit';
import { branchEnvChanges, envSource, installSteps, recipeBox } from './create-plan';
import { holdsWithheld, withheldKeys } from './env';
import { privateRef } from './git';
import type { BranchJob, JobDatabase, JobStep } from './job';
import { branchUrl, isInside, mainSlugOf } from './names';
import { afterDatabase, buildCommands, finish, type BuiltPlan, type PlanDeps } from './plan-common';
import { branchRecipe, commandLine } from './recipe';
import { remoteEndpoint, type RemoteEndpoint } from '#core/util/git-remote';
import { branchSiteOf, recordedDatabase, repositoryFor, type BranchSite } from './site-plan';

// Local sites design §9.2 and review's Phase 2 plan §1.2 item 1: the plan that moves a running branch site to a new
// head and keeps its database. It fetches what the site's first run fetched (a pull request's head, pinned to the commit
// the user reviewed), checks the commit out in the site's own worktree, installs again where a lockfile changed,
// migrates without seeding, runs the build again and restarts. Its .env stays as it is: someone else's code is updated
// only to a pinned commit, and only on a .env its first run wrote without the main checkout's secrets. What it installs
// and builds comes from the commit it moves to, and the checkout keeps the .env and the SQLite file as they are (the
// security review of #305).

const PULL_REF = /^refs\/pull\/([1-9][0-9]{0,9})\/head$/;

/** The pull request the site runs, from its ref; null for a branch. */
const pullNumberOf = (ref: string): number | null => {
  const number = PULL_REF.exec(ref)?.[1];
  return number === undefined ? null : Number(number);
};

/**
 * The site's worktree, refused unless it is there, isn't the main checkout, and git lists it as a worktree of the
 * repository.
 */
async function checkedWorktree(record: BranchSite, repository: string, deps: PlanDeps): Promise<void> {
  const worktree = record.branch.worktreePath;
  const gone = (why: string) =>
    suiteError('INVALID_INPUT', `${worktree} ${why}`, {
      hint: 'Remove the branch site, then run the branch again.',
    });
  if (!(await deps.exists(worktree))) throw gone('is gone');
  const real = await deps.realpath(worktree);
  if (real === (await deps.realpath(repository))) throw gone('is the repository’s main checkout');
  if (!(await deps.git.worktrees(repository)).some((entry) => entry.path === real))
    throw gone(`isn’t a worktree of ${repository}`);
  if (!isInside(record.rootPath, worktree)) throw gone(`doesn’t hold the site’s folder ${record.rootPath}`);
}

/**
 * The files the update keeps as they are, its .env and its SQLite file, each refused unless it is missing or a regular
 * file in a folder that resolves inside the worktree: a link there would hand the migrate and the restarted site the
 * main checkout's secrets or database.
 */
async function keptFiles(record: BranchSite, db: JobDatabase | null, deps: PlanDeps): Promise<string[]> {
  const worktree = record.branch.worktreePath;
  const real = await deps.realpath(worktree);
  const kept: [string, string][] = [['.env', path.join(record.rootPath, '.env')]];
  if (db?.file) kept.push(['SQLite file', db.file]);
  for (const [what, file] of kept) {
    const inside = isInside(file, worktree) && isInside(await deps.realpath(path.dirname(file)), real);
    if (!inside || ((await deps.exists(file)) && !(await deps.isFile(file))))
      throw suiteError(
        'INVALID_INPUT',
        `${record.branch.name}’s ${what} isn’t a regular file in its worktree: remove the branch site and run it again`,
      );
  }
  return kept.map(([, file]) => file);
}

export async function updatePlan(
  request: Extract<BranchPlanRequest, { kind: 'update' }>,
  deps: PlanDeps,
): Promise<BuiltPlan> {
  const record = branchSiteOf(deps.store, request.siteId);
  const { branch } = record;
  const { ref } = branch;
  if (!RemoteRefSchema.safeParse(ref).success)
    throw suiteError('INVALID_INPUT', `${branch.name} runs ${ref}, which can’t be fetched again`);
  const pullRequest = request.pullRequest ?? null;
  if (pullRequest !== null && pullNumberOf(ref) !== pullRequest.number)
    throw suiteError('INVALID_INPUT', `${branch.name} doesn’t run pull request #${pullRequest.number}`);
  const untrusted = isUntrustedBranchRun({ remoteRef: ref, ...(pullRequest ? { pullRequest } : {}) });
  // RV5: what runs is a commit the user reviewed, which main's box then asks about for its own.
  const reviewed = pullRequest?.headSha ?? null;
  if (untrusted && reviewed === null)
    throw suiteError(
      'INVALID_INPUT',
      'Update someone else’s pull request from its review, which pins the commit you tested',
    );

  const repository = await repositoryFor(record, deps);
  await checkedWorktree(record, repository, deps);
  const worktree = branch.worktreePath;
  const mainRoot = path.join(repository, path.relative(worktree, record.rootPath));
  const into = privateRef(branch.slug);
  // What the first run fetched is fetched again (its ref is there); a local branch runs at its commit now.
  const lastFetched = await deps.git.commit(repository, into);
  const local =
    pullNumberOf(ref) !== null || lastFetched !== null ? null : await deps.git.commit(repository, ref);
  let endpoint: RemoteEndpoint | null = null;
  if (local === null) {
    const url = await deps.git.originUrl(repository);
    if (url === null) throw suiteError('NOT_FOUND', `${branch.name} is fetched from origin, which is gone`);
    endpoint = remoteEndpoint(url);
  }

  // What it installs and builds: from the commit it moves to when the repository has it, else from the one it fetched
  // last or the worktree's; the checkout refuses a commit whose files say otherwise, and the next plan reads it.
  const readAt =
    local ??
    (reviewed === null ? null : await deps.git.commit(repository, reviewed)) ??
    lastFetched ??
    (await deps.git.commit(worktree, 'HEAD'));
  const siteFolder = treePath(worktree, record.rootPath);
  const [facts, file, dirty, source, branchEnv] = await Promise.all([
    readAt === null ? null : commitFacts(deps.git, repository, readAt, siteFolder),
    record.projectId === null ? null : deps.projectFile(record.projectId),
    deps.git.dirty(worktree),
    envSource(mainRoot, deps),
    deps.readText(path.join(record.rootPath, '.env')),
  ]);
  if (facts === null) throw suiteError('TOOL_FAILED', `git couldn’t read the commit ${worktree} is at`);
  const recipe = branchRecipe(file);
  // The record doesn't say which mode made the database, and the recipe's may have changed since (to copy, or empty):
  // the update keeps the database as it is, migrated, never seeded, created or copied.
  const db = recordedDatabase(record, 'migrate', mainRoot);
  const keep = await keptFiles(record, db, deps);
  const url = branchUrl(branch.slug, mainSlugOf(record, deps.store), deps.router().port);
  const withheld =
    source && untrusted ? withheldKeys(source.text, branchEnvChanges(url, db, recipe.env)) : [];
  if (source && branchEnv !== null && holdsWithheld(branchEnv, source.text, withheld))
    throw suiteError(
      'INVALID_INPUT',
      `${branch.name}’s .env holds secrets from the main checkout’s: remove the branch site and run it again`,
    );

  const build = buildCommands(recipe, facts.vite);
  const steps: JobStep[] = [
    ...(local === null
      ? [{ id: 'fetch' as const, do: 'fetch' as const, ref, into, expected: reviewed, endpoint }]
      : []),
    { id: 'checkout', do: 'checkout', commit: local ?? into, keep, facts },
    ...installSteps(facts, facts.packageManager).map((step) => ({ ...step, do: 'reinstall' as const })),
    // The branch database keeps its data: migrated, never seeded, and the setup commands aren't run again.
    ...afterDatabase(facts.laravel, db, false, { setup: [], build }),
    { id: 'restart', do: 'restart' },
  ];

  const warnings: BranchWarning[] = [];
  if (dirty) warnings.push('dirtyWorktree');
  if (!deps.router().listening) warnings.push('noRouter');
  if (untrusted) warnings.push('fork');
  if (withheld.length > 0) warnings.push('secretsWithheld');

  const job: BranchJob = {
    kind: 'update',
    projectId: record.projectId,
    context: approvalContext(record),
    riskClass: 'execute',
    repository,
    worktree,
    siteRoot: record.rootPath,
    database: db,
    // As create's: the recipe's processes too, which the restart starts, so a fork with no build of its own still asks.
    ...recipeBox(recipe.build.map(commandLine), recipeProcessLines(readSitesSection(file).section)),
    pm: facts.packageManager ?? 'npm',
    steps,
    siteId: record.id,
    untrusted,
    create: null,
  };
  return finish(
    job,
    {
      site: { name: record.name, slug: branch.slug, url, worktreePath: worktree },
      head: { ref, sha: local ?? reviewed },
      pullRequest,
      env: [],
      statements: [],
      warnings,
      // Someone else's commit runs together with whatever changes the worktree has: the branch's name is typed first.
      typed: dirty && untrusted ? record.name : null,
      php: await deps.php(record),
    },
    deps,
  );
}
