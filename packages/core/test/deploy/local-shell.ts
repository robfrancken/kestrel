import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SshSession } from '@suite/ssh';

// The deploy tests' stand-in for a Server's shell: the local one (the tests that use it skip on Windows).

/** The system's own tools only: a developer's PHP or Composer wrapper can take seconds to answer. */
export const LOCAL_ENV = { PATH: '/usr/bin:/bin', HOME: tmpdir() };

/** A session that runs each command with the local shell, as the server's would, with `env` as its environment. */
export const localSession = (env: NodeJS.ProcessEnv = LOCAL_ENV): SshSession => ({
  exec: (command) => {
    try {
      return Promise.resolve({
        stdout: execFileSync('sh', ['-c', command], { encoding: 'utf8', env }),
        stderr: '',
        code: 0,
      });
    } catch (error) {
      return Promise.resolve({ stdout: '', stderr: '', code: (error as { status?: number }).status ?? 1 });
    }
  },
  spawn: (command) => {
    const child = spawn('sh', ['-c', command], { env, stdio: 'pipe' });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      child.on('close', (code, signal) => resolve({ code, signal })),
    );
    return Promise.resolve({
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      exited,
      kill: () => child.kill('SIGKILL'),
    });
  },
  close: () => Promise.resolve(),
});

/**
 * A folder of shims to put first on PATH, or '' with GNU mv. BSD mv (macOS) has no -T; its -h is the same here:
 * deploy_switch_to renames the new link over `current` instead of moving it into the release `current` points to.
 */
export function gnuMvShims(root: string): string {
  if (spawnSync('mv', ['--version']).status === 0) return '';
  const dir = join(root, 'bin');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'mv'),
    '#!/bin/bash\nargs=()\nfor a in "$@"; do if [ "$a" = -fT ]; then args+=(-fh); else args+=("$a"); fi; done\n' +
      'exec /bin/mv "${args[@]}"\n',
    { mode: 0o755 },
  );
  return `${dir}:`;
}
