import path from 'node:path';

import { suiteError, type PackageManager } from '@suite/contracts';

import { readJsonObject } from '#core/projects/detect';
import { appFacts } from '../detect';
import { FROZEN_INSTALL } from '../tasks';
import type { GitQueries, TreeEntry } from './git';

// Local sites design §9.2 and the security review of #305 (B1): what an update reads of the commit it moves a branch
// site to, before the checkout. git switch replaces ignored files without a word, so a commit that tracks the site's
// .env or SQLite file, or turns one of their folders into a link, would hand the update's migrate and the restarted
// site the main checkout's secrets or database. Names are compared as macOS and Windows disks compare them. What the
// update installs and builds is read from the same commit, so a lockfile or Vite the commit adds gets its step.

export type { TreeEntry } from './git';

/** What an update installs and builds, as a commit's files say: the steps its plan lists. */
export interface InstallFacts {
  laravel: boolean;
  packageManager: PackageManager | null;
  vite: boolean;
  /** composer.json, so vendor/ is installed. */
  composer: boolean;
  /** The package manager's lockfile, so node_modules/ is installed. */
  jsLock: boolean;
}

const FOLDER = '040000';
const FILES = new Set(['100644', '100755']);

/** A name as a case-insensitive disk sees it: without case, in one Unicode form. */
const folded = (name: string): string => name.normalize('NFC').toLowerCase();

const joined = (folder: string, name: string): string => (folder === '' ? name : `${folder}/${name}`);

/** A path below the worktree as a commit's tree names it: relative, `/`-separated. */
export const treePath = (worktree: string, file: string): string =>
  path.relative(worktree, file).split(path.sep).join('/');

/**
 * The first of `paths` (relative to the worktree, `/`-separated) that checking `commit` out would replace: one the
 * commit tracks, as anything, or one below a folder the commit tracks as something other than a folder. A folder git
 * can't list counts as replacing. null when the commit leaves them all alone.
 */
export async function replacedPath(
  git: Pick<GitQueries, 'entries'>,
  cwd: string,
  commit: string,
  paths: readonly string[],
): Promise<string | null> {
  const listed = new Map<string, Promise<TreeEntry[] | null>>();
  const list = (folder: string): Promise<TreeEntry[] | null> => {
    let entries = listed.get(folder);
    if (!entries) listed.set(folder, (entries = git.entries(cwd, commit, folder)));
    return entries;
  };
  /** Whether the commit puts anything at `segments` below `folder` (spelled as the commit spells it). */
  async function replaces(folder: string, [name, ...rest]: readonly string[]): Promise<boolean> {
    const entries = await list(folder);
    if (entries === null) return true;
    // Two names git keeps apart can be one folder on disk: every match is checked.
    const matches = entries.filter((entry) => folded(entry.name) === folded(name ?? ''));
    if (rest.length === 0) return matches.length > 0;
    for (const match of matches)
      if (match.mode !== FOLDER || (await replaces(joined(folder, match.name), rest))) return true;
    return false;
  }
  for (const file of paths) if (await replaces('', file.split('/'))) return file;
  return null;
}

/** What `folder` (from the top, '' for it) of `commit` installs and builds; null when git can't list it. */
export async function commitFacts(
  git: Pick<GitQueries, 'entries' | 'show'>,
  cwd: string,
  commit: string,
  folder: string,
): Promise<InstallFacts | null> {
  const entries = await git.entries(cwd, commit, folder);
  if (entries === null) return null;
  // A manifest committed as a link is never read: its text would be the link's target.
  const files = new Set(entries.filter((entry) => FILES.has(entry.mode)).map((entry) => entry.name));
  const manifest = (name: string) =>
    files.has(name)
      ? readJsonObject(joined(folder, name), (file) => git.show(cwd, commit, file))
      : Promise.resolve(null);
  const [composer, pkg] = await Promise.all([manifest('composer.json'), manifest('package.json')]);
  const facts = appFacts(new Set(entries.map((entry) => entry.name)), composer, pkg);
  return {
    ...facts,
    composer: files.has('composer.json'),
    jsLock: facts.packageManager !== null && files.has(FROZEN_INSTALL[facts.packageManager].lockfile),
  };
}

export const sameFacts = (a: InstallFacts, b: InstallFacts): boolean =>
  a.laravel === b.laravel &&
  a.packageManager === b.packageManager &&
  a.vite === b.vite &&
  a.composer === b.composer &&
  a.jsLock === b.jsLock;

/**
 * Refuses (INVALID_INPUT) a commit an update must not check out: one that would replace a file of `keep` (the branch's
 * .env and SQLite file), or whose files install or build otherwise than `facts`, what the plan read of the commit it
 * could see then. The commit is read before anything in the worktree changes.
 */
export async function checkCommit(
  git: Pick<GitQueries, 'entries' | 'show'>,
  repository: string,
  commit: string,
  update: { worktree: string; siteRoot: string; keep: readonly string[]; facts: InstallFacts },
): Promise<void> {
  const keep = update.keep.map((file) => treePath(update.worktree, file));
  const replaced = await replacedPath(git, repository, commit, keep);
  if (replaced !== null)
    throw suiteError(
      'INVALID_INPUT',
      `The new commit would replace the branch site’s ${replaced}: the site isn’t updated`,
      {
        hint: 'Test this pull request in a branch site of its own, or not at all.',
      },
    );
  const facts = await commitFacts(git, repository, commit, treePath(update.worktree, update.siteRoot));
  if (facts === null || !sameFacts(facts, update.facts))
    throw suiteError(
      'INVALID_INPUT',
      'The new commit installs or builds differently than the plan read: plan the update again',
    );
}
