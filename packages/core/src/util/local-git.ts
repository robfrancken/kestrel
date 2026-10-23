import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

import { childEnv } from '#core/runtimes';
import { GUI_EXTRA_DIRS, realFileSystem, which } from '#core/util/which';

// The user's own git on this machine, for every applet that runs it (local sites design §9.1, deploy Phase 2 plan PR
// 18): where it is, the environment each git command gets, and a short query's output. Callers pass argv only, and say
// what a missing git means in their own words.

/**
 * The environment every git command gets: the core's, minus its secrets, and never a prompt. Git LFS doesn't download
 * on checkout (`worktree add`): a pull request's .lfsconfig could send it to a host the Network ledger doesn't list.
 */
export const gitEnv = (): NodeJS.ProcessEnv => ({
  ...childEnv(),
  GIT_TERMINAL_PROMPT: '0',
  GIT_LFS_SKIP_SMUDGE: '1',
});

/** The git binary on PATH or the usual install folders; null without one. */
export function findGit(platform: NodeJS.Platform = process.platform): string | null {
  return which('git', {
    pathEnv: process.env['PATH'],
    platform,
    fs: realFileSystem,
    ...(platform === 'win32' ? { extensions: ['.exe'] } : { extraDirs: GUI_EXTRA_DIRS(homedir()) }),
  });
}

/** A short git command's exit code (null when killed, by its timeout say) and output. */
export interface GitOutput {
  code: number | null;
  stdout: string;
}

/**
 * Runs one short git command: argv only, `env` (gitEnv() unless given), stdin closed, no window, within `timeoutMs` and
 * `maxBuffer` bytes of output. Rejects with `missing()` when the binary isn't there; any other failure resolves with
 * its code.
 */
export function runGit(
  binary: string,
  args: readonly string[],
  cwd: string,
  options: { timeoutMs: number; maxBuffer: number; missing: () => Error; env?: NodeJS.ProcessEnv },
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
      },
      (error, stdout) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') reject(options.missing());
        else resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout });
      },
    ).stdin?.end();
  });
}
