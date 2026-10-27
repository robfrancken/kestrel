import type { ChildProcess } from 'node:child_process';

import { killProcessTree, spawnInGroup } from '#core/jobs/process-tree';
import { childEnv, claimRuntime } from '#core/runtimes';
import {
  KILL_WAIT_MS,
  once,
  RunnerStartError,
  within,
  type ResolvedTarget,
  type Runner,
  type RunnerProcess,
} from './types';

// The local target (run-code design §3.3): the interpreter as the leader of its own process group in the run's
// folder, so cancel reaches anything the code started too. The run claims its binary in shared runtimes until it
// exits, so a managed PHP isn't removed under it (the follow-up to #340).

/** Resolves once the child is running; rejects with the spawn error (a missing binary, a missing folder). */
export function spawned(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', reject);
  });
}

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Resolves once the process group is gone (POSIX), or right away on Windows. */
async function groupGone(pid: number | undefined): Promise<void> {
  if (pid === undefined || process.platform === 'win32') return;
  while (groupAlive(pid)) await new Promise((resolve) => setTimeout(resolve, 25));
}

/** The pieces of a RunnerProcess every child-process runner shares; `stop` runs once, before the tree is killed. */
export function childProcess(child: ChildProcess, stop?: () => Promise<void>): RunnerProcess {
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new Error('The runner needs piped stdio');
  // The script may still be streaming in when the process dies: that's the process's exit, not an error.
  stdin.on('error', () => undefined);
  return {
    stdin,
    stdout,
    stderr,
    exited,
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    kill: once(async () => {
      await stop?.();
      killProcessTree(child, 500);
      await within(
        exited.then(() => groupGone(child.pid)),
        KILL_WAIT_MS,
      );
    }),
  };
}

export const localRunner: Runner<Extract<ResolvedTarget, { kind: 'local' }>> = {
  kind: 'local',
  async start(target, ctx) {
    const release = claimRuntime(target.binary);
    const child = spawnInGroup(target.binary, ctx.interpreterArgs, {
      cwd: target.cwd,
      env: target.env ?? childEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.once('close', release);
    try {
      await spawned(child);
    } catch (error) {
      release();
      const code = (error as NodeJS.ErrnoException).code;
      throw new RunnerStartError('phpNotFound', code === undefined ? undefined : `${code}`);
    }
    return childProcess(child);
  },
};
