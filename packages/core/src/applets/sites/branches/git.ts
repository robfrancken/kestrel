import path from 'node:path';

import { toolData } from '@suite/contracts';

import { findGit, runGit, type GitOutput } from '#core/util/local-git';
import { sitesError } from '../view';

// Local sites design §9.1: the user's own git, with argv only. Refs and paths come after `--` wherever git reads
// options. Branch names and refs were checked against git's check-ref-format rules by the contract's isRefName (no
// leading `-`); git check-ref-format itself isn't run. git never waits for a password: no terminal prompt, stdin
// closed, and (for the long commands the runner spawns) its own session without a terminal. Short queries run here;
// fetch and the worktree commands are steps with a log.

const QUERY_TIMEOUT_MS = 15_000;

/** The git binary on PATH or the usual install folders; TOOL_NOT_FOUND (gitNotFound) without one. */
export function gitBinary(platform: NodeJS.Platform = process.platform): string {
  const found = findGit(platform);
  if (found === null)
    throw sitesError('TOOL_NOT_FOUND', 'git was not found', 'gitNotFound', 'Install git.', toolData('git'));
  return found;
}

export interface WorktreeEntry {
  path: string;
  head: string | null;
  /** `refs/heads/<name>` when a branch is checked out there; null when detached. */
  branch: string | null;
}

/** An entry of a commit's tree: its mode (`040000` a folder, `120000` a link, `100644` a file …) and its name. */
export interface TreeEntry {
  mode: string;
  name: string;
}

export interface GitQueries {
  /** The repository's top level, or null when `cwd` isn't in one. */
  topLevel(cwd: string): Promise<string | null>;
  /** The commit `rev` names (`refs/heads/x`, a fetch's private ref), or null. */
  commit(cwd: string, rev: string): Promise<string | null>;
  /** A commit's subject line. */
  subject(cwd: string, sha: string): Promise<string>;
  /** The URL `git fetch origin` uses, insteadOf applied; null without an `origin`. */
  originUrl(cwd: string): Promise<string | null>;
  worktrees(cwd: string): Promise<WorktreeEntry[]>;
  /** Changes git would refuse to remove a worktree over: modified or untracked files, ignored ones aside. */
  dirty(cwd: string): Promise<boolean>;
  /**
   * The full names of the branches and of origin's remote-tracking branches (`refs/heads/*`, `refs/remotes/origin/*`),
   * most recent commit first, at most BRANCH_SCAN of them. Reads refs only: no fetch.
   */
  branches(cwd: string): Promise<string[]>;
  /**
   * The entries of `folder` (from the top, `/`-separated, '' for the top itself) in `commit`'s tree, read literally
   * (no pathspec magic or wildcards); null when git can't list them.
   */
  entries(cwd: string, commit: string, folder: string): Promise<TreeEntry[] | null>;
  /** The text of `file` (from the top) in `commit`, at most MAX_SHOW_BYTES; null when there is none. */
  show(cwd: string, commit: string, file: string): Promise<string | null>;
}

const run = (binary: string, args: readonly string[], cwd: string): Promise<GitOutput> =>
  runGit(binary, args, cwd, {
    timeoutMs: QUERY_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    missing: () =>
      sitesError('TOOL_NOT_FOUND', 'git was not found', 'gitNotFound', 'Install git.', toolData('git')),
  });

/** A commit's full id, as git names one (SHA-1 or SHA-256). */
export const SHA = /^[0-9a-f]{40,64}$/;

/**
 * How many refs `branches` reads: enough for both of sites.branches.refs' lists and the local names its remote list
 * leaves out, and at most about 2.6 MB of output (a ref name is at most 256 characters after its namespace).
 */
const BRANCH_SCAN = 10_000;

/** The largest file `show` reads: a composer.json or package.json, as detection reads them. */
const MAX_SHOW_BYTES = 1024 * 1024;

/** One line of `git ls-tree -z`: mode, type, object id, a tab, the path. */
const TREE_LINE = /^([0-7]{6}) [a-z]+ [0-9a-f]{40,64}\t(.+)$/s;

/** `git worktree list --porcelain` read: a record per worktree, its fields ended by `eol`, an empty field after each. */
function worktreeEntries(text: string, eol: '\0' | '\n'): WorktreeEntry[] {
  return text
    .split(eol + eol)
    .map((record) => {
      const fields = record.split(eol);
      const field = (name: string) =>
        fields.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1) ?? null;
      const where = field('worktree');
      return where === null
        ? null
        : { path: path.resolve(where), head: field('HEAD'), branch: field('branch') };
    })
    .filter((entry): entry is WorktreeEntry => entry !== null);
}

export function gitQueries(binary: string): GitQueries {
  const ok = async (cwd: string, args: string[]): Promise<string | null> => {
    const { code, stdout } = await run(binary, args, cwd);
    return code === 0 ? stdout.trim() : null;
  };
  return {
    async topLevel(cwd) {
      const found = await ok(cwd, ['rev-parse', '--show-toplevel']);
      return found === null || found === '' ? null : path.resolve(found);
    },
    async commit(cwd, rev) {
      const sha = await ok(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
      return sha !== null && SHA.test(sha) ? sha : null;
    },
    async subject(cwd, sha) {
      return (await ok(cwd, ['log', '-1', '--format=%s', '--end-of-options', sha])) ?? '';
    },
    async originUrl(cwd) {
      const url = await ok(cwd, ['remote', 'get-url', 'origin']);
      return url === '' ? null : url;
    },
    async worktrees(cwd) {
      // -z (git 2.36): a path is written as it is, so one with a newline in it could forge a line without it. Older
      // git has only the newline form.
      const nul = await run(binary, ['worktree', 'list', '--porcelain', '-z'], cwd);
      if (nul.code === 0) return worktreeEntries(nul.stdout, '\0');
      const lines = await ok(cwd, ['worktree', 'list', '--porcelain']);
      return lines === null ? [] : worktreeEntries(lines.replace(/\r\n/g, '\n'), '\n');
    },
    async dirty(cwd) {
      const { code, stdout } = await run(binary, ['status', '--porcelain', '--ignored=no'], cwd);
      // A status that fails counts as dirty: removing then needs the typed confirmation.
      return code !== 0 || stdout.trim() !== '';
    },
    async branches(cwd) {
      // The patterns are fixed, and after `--` all the same.
      const text =
        (await ok(cwd, [
          'for-each-ref',
          '--sort=-committerdate',
          `--count=${BRANCH_SCAN}`,
          '--format=%(refname)',
          '--',
          'refs/heads/',
          'refs/remotes/origin/',
        ])) ?? '';
      return text.split(/\r?\n/).filter((line) => line !== '');
    },
    async entries(cwd, commit, folder) {
      if (!SHA.test(commit)) return null;
      const prefix = folder === '' ? '' : `${folder}/`;
      // The trailing slash lists the folder's contents; --literal-pathspecs reads a name like `:(top)x` as itself.
      const { code, stdout } = await run(
        binary,
        [
          '--literal-pathspecs',
          'ls-tree',
          '-z',
          '--full-tree',
          commit,
          ...(prefix === '' ? [] : ['--', prefix]),
        ],
        cwd,
      );
      if (code !== 0) return null;
      return stdout
        .split('\0')
        .filter((line) => line !== '')
        .flatMap((line) => {
          const [, mode, name] = TREE_LINE.exec(line) ?? [];
          return mode !== undefined && name?.startsWith(prefix) === true
            ? [{ mode, name: name.slice(prefix.length) }]
            : [];
        });
    },
    async show(cwd, commit, file) {
      if (!SHA.test(commit)) return null;
      const { code, stdout } = await run(binary, ['cat-file', 'blob', `${commit}:${file}`], cwd);
      return code === 0 && stdout.length <= MAX_SHOW_BYTES ? stdout : null;
    },
  };
}

/**
 * The ref a branch site's fetch writes: its own, where FETCH_HEAD is shared with the user's fetches and any other run's.
 * The slug is a host-name label, so the ref is always a valid name.
 */
export const privateRef = (slug: string): string => `refs/suite/sites/${slug}`;

/**
 * `git fetch` of one ref from origin into `into`: no tags, no submodules, the refspec after `--`. The `+` lets a pull
 * request that was force-pushed since an earlier run replace what `into` held.
 */
export const fetchArgs = (ref: string, into: string): string[] => [
  'fetch',
  '--no-tags',
  '--no-recurse-submodules',
  '--',
  'origin',
  `+${ref}:${into}`,
];

/** A detached worktree at `commit`: no local branch is created or moved, and none can be "checked out elsewhere". */
export const worktreeAddArgs = (worktree: string, commit: string): string[] => [
  'worktree',
  'add',
  '--detach',
  '--',
  worktree,
  commit,
];

/**
 * Moves a worktree to `commit`, detached (update): no submodules, and the commit after `--`, which git switch reads as a
 * commit, never as an option or a path (git checkout --detach takes no `--`). Uncommitted changes are kept, or git
 * stops when the commit would overwrite them.
 */
export const checkoutArgs = (commit: string): string[] => [
  'switch',
  '--detach',
  '--no-recurse-submodules',
  '--',
  commit,
];

/** Deletes a ref; a ref that is gone already is no error. */
export const refDeleteArgs = (ref: string): string[] => ['update-ref', '-d', '--', ref];

export const worktreeRemoveArgs = (worktree: string, force: boolean): string[] => [
  'worktree',
  'remove',
  ...(force ? ['--force'] : []),
  '--',
  worktree,
];
