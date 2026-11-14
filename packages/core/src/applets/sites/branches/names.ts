import { createHash } from 'node:crypto';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { AppStore, SiteRecord } from '#core/store/types';
import { slugOf } from '../records';

// Local sites design §9.1, §7.2 and D5: what a branch run calls things. The worktree goes beside the repository, in
// `<folder>.worktrees`, so it shares the filesystem (cheap clones) and editors see it, or under `sites.worktreesFolder`
// when that is set (sites Phase 2 plan, builder's choice 13); its database is the main one's name with the branch's
// slug, safe to quote in any dialect; its host on the router is `<branch>.<main site>.localhost`.

/** MySQL's and Postgres's longest identifier. */
const MAX_DATABASE_NAME = 63;
const HASH_SUFFIX = 6;

/**
 * `<main database>_<branch slug>`: lowercase letters, digits and underscores only; cut to 63 characters with `_` and a
 * 6-character hash of the whole name when longer, so two long branches don't meet.
 */
export function branchDatabaseName(mainDatabase: string, branchSlug: string): string {
  const main = mainDatabase === '' ? 'site' : mainDatabase;
  const name = `${main}_${branchSlug}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (name.length <= MAX_DATABASE_NAME) return name;
  const hash = createHash('sha256').update(name).digest('hex').slice(0, HASH_SUFFIX);
  return `${name.slice(0, MAX_DATABASE_NAME - HASH_SUFFIX - 1)}_${hash}`;
}

/**
 * D5: `<parent of the repository>/<its folder>.worktrees/<branch slug>`, or `<folder>/<its folder>.worktrees/<branch
 * slug>` under `sites.worktreesFolder` (`folder`, checked by the plan).
 */
export const worktreePath = (topLevel: string, branchSlug: string, folder = ''): string =>
  path.join(
    folder === '' ? path.dirname(topLevel) : folder,
    `${path.basename(topLevel)}.worktrees`,
    branchSlug,
  );

/** Whether `file` is `folder` or inside it (both resolved). */
export function isInside(file: string, folder: string): boolean {
  const inside = path.relative(folder, file);
  return !inside.startsWith('..') && !path.isAbsolute(inside);
}

/** The branch site's folder: where the main site sits in its repository, in the worktree (a monorepo's app). */
export function siteRootIn(worktree: string, topLevel: string, mainRoot: string): string {
  if (!isInside(mainRoot, topLevel))
    throw suiteError('INVALID_INPUT', `${mainRoot} is not inside its git repository ${topLevel}`);
  return path.join(worktree, path.relative(topLevel, mainRoot));
}

/** §7.2: a main site's host on the router. */
export const mainHost = (slug: string): string => `${slug}.localhost`;

/** §7.2: a branch's host on the router, under its main site. */
export const branchHost = (branchSlug: string, mainSlug: string): string =>
  `${branchSlug}.${mainHost(mainSlug)}`;

/** The router's URL for a host: with no port on 80, which a browser leaves out. */
export const routerUrl = (host: string, routerPort: number): string =>
  routerPort === 80 ? `http://${host}` : `http://${host}:${routerPort}`;

/** §7.2: the router's URL for a branch, under its main site: the branch's APP_URL. */
export const branchUrl = (branchSlug: string, mainSlug: string, routerPort: number): string =>
  routerUrl(branchHost(branchSlug, mainSlug), routerPort);

/**
 * The slug a branch site's host goes under: its main site's, else (a branch that is its own main site) its Project's
 * name, as the create plan named it.
 */
export function mainSlugOf(record: SiteRecord, store: Pick<AppStore, 'sites' | 'projects'>): string {
  const mainId = record.branch?.mainSiteId;
  const main = mainId !== undefined && mainId !== record.id ? store.sites.get(mainId) : null;
  if (main) return main.slug;
  const project = record.projectId === null ? null : store.projects.get(record.projectId);
  return project ? slugOf(project.data.name) : record.slug;
}

/**
 * A site's host on the router: `<slug>.localhost`, or `<branch>.<main site>.localhost` for a branch site, and (2.73.0)
 * `pr-<n>-image.<main site>.localhost` for an image site.
 */
export function siteHost(record: SiteRecord, store: Pick<AppStore, 'sites' | 'projects'>): string {
  if (record.branch) return branchHost(record.branch.slug, mainSlugOf(record, store));
  if (record.image)
    return branchHost(record.image.slug, store.sites.get(record.image.mainSiteId)?.slug ?? record.slug);
  return mainHost(record.slug);
}

/** The repository a worktree made by worktreePath belongs to: `<parent>/<folder>.worktrees/<slug>` → `<parent>/<folder>`. */
export const repositoryOf = (worktree: string): string => {
  const folder = path.dirname(worktree);
  return path.join(path.dirname(folder), path.basename(folder).replace(/\.worktrees$/, ''));
};
