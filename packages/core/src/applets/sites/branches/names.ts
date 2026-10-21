import { createHash } from 'node:crypto';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

// Local sites design §9.1, §7.2 and D5: what a branch run calls things. The worktree goes beside the repository, in
// `<folder>.worktrees`, so it shares the filesystem (cheap clones) and editors see it; its database is the main one's
// name with the branch's slug, safe to quote in any dialect.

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

/** D5: `<parent of the repository>/<its folder>.worktrees/<branch slug>`. */
export const worktreePath = (topLevel: string, branchSlug: string): string =>
  path.join(path.dirname(topLevel), `${path.basename(topLevel)}.worktrees`, branchSlug);

/** The branch site's folder: where the main site sits in its repository, in the worktree (a monorepo's app). */
export function siteRootIn(worktree: string, topLevel: string, mainRoot: string): string {
  const inside = path.relative(topLevel, mainRoot);
  if (inside.startsWith('..') || path.isAbsolute(inside))
    throw suiteError('INVALID_INPUT', `${mainRoot} is not inside its git repository ${topLevel}`);
  return path.join(worktree, inside);
}

/** §7.2: the router's name for a branch, under its main site. */
export const branchUrl = (branchSlug: string, mainSlug: string, routerPort: number): string =>
  `http://${branchSlug}.${mainSlug}.localhost:${routerPort}`;

/** The repository a worktree made by worktreePath belongs to: `<parent>/<folder>.worktrees/<slug>` → `<parent>/<folder>`. */
export const repositoryOf = (worktree: string): string => {
  const folder = path.dirname(worktree);
  return path.join(path.dirname(folder), path.basename(folder).replace(/\.worktrees$/, ''));
};
