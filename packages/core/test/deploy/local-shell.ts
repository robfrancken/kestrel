import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

import type { SshSession } from '@suite/ssh';

// The deploy tests' stand-in for a Server's shell: the local one (the tests that use it skip on Windows).

/** The system's own tools only: a developer's PHP or Composer wrapper can take seconds to answer. */
export const LOCAL_ENV = { PATH: '/usr/bin:/bin', HOME: tmpdir() };

/** A session that runs each command with the local shell, as the server's would. */
export const localSession = (): SshSession => ({
  exec: (command) => {
    try {
      return Promise.resolve({
        stdout: execFileSync('sh', ['-c', command], { encoding: 'utf8', env: LOCAL_ENV }),
        stderr: '',
        code: 0,
      });
    } catch (error) {
      return Promise.resolve({ stdout: '', stderr: '', code: (error as { status?: number }).status ?? 1 });
    }
  },
  spawn: () => Promise.reject(new Error('not used')),
  close: () => Promise.resolve(),
});
