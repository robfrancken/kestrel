import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

import { suiteError, toolData } from '@suite/contracts';

import { childEnv } from '#core/runtimes';
import { GUI_EXTRA_DIRS, isAbsoluteProgram, programPath, realFileSystem, which } from '#core/util/which';

// The user's own git on this machine, for every applet that runs it (local sites design §9.1, deploy Phase 2 plan PR
// 18, WP 5.20 PR 7): where it is, the environment each git command gets, a command's output, and the options that keep
// blobs as committed. Callers pass argv only, and say what a missing git means in their own words.

/** The GIT_* variables a git command keeps from the user's environment: how it reaches an SSH remote. */
const KEPT_GIT_VARIABLES = new Set(['GIT_SSH', 'GIT_SSH_COMMAND']);

/**
 * The environment every git command gets: the core's, minus its secrets and every GIT_* variable but GIT_SSH and
 * GIT_SSH_COMMAND (a user's GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE or GIT_CONFIG_PARAMETERS would point a command at
 * another repository or another config: briefs/sync-plan.md change 5), and never a prompt, from git or a credential
 * manager. Git LFS doesn't download on checkout (`worktree add`): a pull request's .lfsconfig could send it to a host
 * the Network ledger doesn't list. The system's gitattributes file is ignored, so it can't name a filter.
 */
export const gitEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(childEnv(env)).filter(([key]) => {
      const upper = key.toUpperCase();
      return !upper.startsWith('GIT_') || KEPT_GIT_VARIABLES.has(upper);
    }),
  ),
  GIT_TERMINAL_PROMPT: '0',
  GIT_LFS_SKIP_SMUDGE: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GCM_INTERACTIVE: 'never',
});

/**
 * The git binary on PATH's absolute folders, then the usual install folders; null without one. A relative PATH entry
 * is never searched: it would find a `git` in whatever folder the core runs in.
 */
export function findGit(
  platform: NodeJS.Platform = process.platform,
  opts: { pathEnv?: string; home?: string; extraDirs?: readonly string[] } = {},
): string | null {
  const home = opts.home ?? homedir();
  const raw = opts.pathEnv ?? process.env['PATH'];
  const windows = platform === 'win32';
  const pathEnv = windows
    ? programPath(raw, platform, home)
    : (raw ?? '')
        .split(':')
        .filter((dir) => isAbsoluteProgram(dir, platform))
        .join(':');
  return which('git', {
    pathEnv,
    platform,
    fs: realFileSystem,
    ...(windows ? { extensions: ['.exe'] } : { extraDirs: opts.extraDirs ?? GUI_EXTRA_DIRS(home) }),
  });
}

/** A git command's exit code (null when killed, by its timeout say) and output. */
export interface GitOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs one git command: argv only, `env` (gitEnv() unless given), stdin closed, no window, within `timeoutMs` and
 * `maxBuffer` bytes of output. Rejects with `missing()` when the binary isn't there, and with an AbortError when
 * `signal` aborts (the process is killed); any other failure resolves with its code.
 */
export function runGit(
  binary: string,
  args: readonly string[],
  cwd: string,
  options: {
    timeoutMs: number;
    maxBuffer: number;
    missing: () => Error;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  },
): Promise<GitOutput> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        cwd,
        env: options.env ?? gitEnv(),
        timeout: options.timeoutMs,
        windowsHide: true,
        maxBuffer: options.maxBuffer,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        if (error && error.name === 'AbortError') {
          const aborted = new Error('The git command was aborted');
          aborted.name = 'AbortError';
          reject(aborted);
        } else if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') reject(options.missing());
        else
          resolve({
            code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
            stdout,
            stderr,
          });
      },
    ).stdin?.end();
  });
}

/** A filter driver's name, as `-c filter.<name>.clean=` can name it: `-c` splits at the first `=`. */
const DRIVER = /^[^=\n]+$/;

/**
 * The `-c` options that keep each blob as committed, both ways: no line-ending conversion, and no filter driver from
 * this machine's config run, clean or smudge (an unlocked git-crypt's smudge would hand out plaintext; a clean filter
 * is a program the repository's attributes can name). A driver whose name `-c` can't name is refused.
 */
export async function rawBlobOptions(
  binary: string,
  cwd: string,
  options: { env: NodeJS.ProcessEnv; signal?: AbortSignal; gitDir?: string },
): Promise<string[]> {
  // Pinned to `gitDir` when given (sync's repository), never one a parent folder or GIT_DIR would find.
  const pin = options.gitDir === undefined ? [] : [`--git-dir=${options.gitDir}`];
  const { code, stdout } = await runGit(
    binary,
    [...pin, 'config', '--name-only', '--get-regexp', '^filter\\.'],
    cwd,
    {
      timeoutMs: 15_000,
      maxBuffer: 1024 * 1024,
      missing: () =>
        suiteError('TOOL_NOT_FOUND', 'git was not found', {
          hint: 'Install git.',
          data: { ...toolData('git') },
        }),
      env: options.env,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  // 1 is "no filter driver"; anything else (a config git can't read) leaves the drivers unknown, so nothing runs.
  if (code !== 0 && code !== 1)
    throw suiteError('TOOL_FAILED', 'git couldn’t read its config to switch the filter drivers off', {
      hint: 'Run git config --list in the repository to see what is wrong.',
    });
  const drivers = new Set(
    stdout
      .split('\n')
      .map((name) => /^filter\.(.+)\.[^.]+$/.exec(name)?.[1])
      .filter((driver): driver is string => driver !== undefined),
  );
  const out = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf'];
  for (const driver of drivers) {
    if (!DRIVER.test(driver))
      throw suiteError('INVALID_INPUT', 'git’s config has a filter driver whose name can’t be switched off', {
        hint: 'Rename the filter driver in your git config.',
      });
    for (const key of ['clean=', 'smudge=', 'process=', 'required=false'])
      out.push('-c', `filter.${driver}.${key}`);
  }
  return out;
}
