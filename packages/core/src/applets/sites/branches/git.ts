import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';

import { childEnv } from '#core/runtimes';
import { GUI_EXTRA_DIRS, realFileSystem, which } from '#core/util/which';
import { sitesError } from '../view';

// Local sites design §9.1: the user's own git, with argv only. Refs and paths come after `--` wherever git reads
// options. Branch names and refs were checked against git's check-ref-format rules by the contract's isRefName (no
// leading `-`); git check-ref-format itself isn't run. git never waits for a password: no terminal prompt, stdin
// closed, and (for the long commands the runner spawns) its own session without a terminal. Short queries run here;
// fetch and the worktree commands are steps with a log.

const QUERY_TIMEOUT_MS = 15_000;

/**
 * The environment every git command gets: the core's, minus its secrets, and never a prompt. Git LFS doesn't download
 * on checkout (`worktree add`): a pull request's .lfsconfig could send it to a host the Network ledger doesn't list.
 */
export const gitEnv = (): NodeJS.ProcessEnv => ({
  ...childEnv(),
  GIT_TERMINAL_PROMPT: '0',
  GIT_LFS_SKIP_SMUDGE: '1',
});

/** The git binary on PATH or the usual install folders; TOOL_NOT_FOUND (gitNotFound) without one. */
export function gitBinary(platform: NodeJS.Platform = process.platform): string {
  const found = which('git', {
    pathEnv: process.env['PATH'],
    platform,
    fs: realFileSystem,
    ...(platform === 'win32' ? { extensions: ['.exe'] } : { extraDirs: GUI_EXTRA_DIRS(homedir()) }),
  });
  if (found === null) throw sitesError('TOOL_NOT_FOUND', 'git was not found', 'gitNotFound', 'Install git.');
  return found;
}

export interface WorktreeEntry {
  path: string;
  head: string | null;
  /** `refs/heads/<name>` when a branch is checked out there; null when detached. */
  branch: string | null;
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
}

interface Output {
  code: number | null;
  stdout: string;
}

function run(binary: string, args: readonly string[], cwd: string): Promise<Output> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { cwd, env: gitEnv(), timeout: QUERY_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT')
          reject(sitesError('TOOL_NOT_FOUND', 'git was not found', 'gitNotFound', 'Install git.'));
        else resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout });
      },
    ).stdin?.end();
  });
}

const SHA = /^[0-9a-f]{40,64}$/;

/**
 * How many refs `branches` reads: enough for both of sites.branches.refs' lists and the local names its remote list
 * leaves out, and at most about 2.6 MB of output (a ref name is at most 256 characters after its namespace).
 */
const BRANCH_SCAN = 10_000;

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
      const text = (await ok(cwd, ['worktree', 'list', '--porcelain'])) ?? '';
      return text
        .split(/\r?\n\r?\n/)
        .map((block) => {
          const field = (name: string) =>
            block
              .split(/\r?\n/)
              .find((line) => line.startsWith(`${name} `))
              ?.slice(name.length + 1) ?? null;
          const where = field('worktree');
          return where === null
            ? null
            : { path: path.resolve(where), head: field('HEAD'), branch: field('branch') };
        })
        .filter((entry): entry is WorktreeEntry => entry !== null);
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

/** Deletes a ref; a ref that is gone already is no error. */
export const refDeleteArgs = (ref: string): string[] => ['update-ref', '-d', '--', ref];

export const worktreeRemoveArgs = (worktree: string, force: boolean): string[] => [
  'worktree',
  'remove',
  ...(force ? ['--force'] : []),
  '--',
  worktree,
];
