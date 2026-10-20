import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

import { windowsSystemProgram } from '#core/util/which';

// Child processes a job can cancel as a whole (spec 01 §4.9): a tool like pg_dump may start helpers of its own, so
// cancel kills the process tree, not just the direct child.

const isWindows = process.platform === 'win32';

/** Spawns `command` as the leader of a new process group (POSIX), so killProcessTree reaches its descendants. */
export function spawnInGroup(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
): ChildProcess {
  return spawn(command, args, { ...options, detached: !isWindows, windowsHide: true });
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Kills `child` and its descendants: SIGTERM to the process group, then SIGKILL after `graceMs` if it hasn't exited.
 * On Windows, `taskkill /T /F`.
 */
export function killProcessTree(child: ChildProcess, graceMs = 500): void {
  if (child.pid !== undefined) killPidTree(child.pid, graceMs);
}

/** killProcessTree by pid, for a process group this core didn't spawn (a site's re-adopted process). */
export function killPidTree(pid: number, graceMs = 500): void {
  if (isWindows) {
    spawn(windowsSystemProgram('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    }).on('error', () => undefined);
    return;
  }
  signalGroup(pid, 'SIGTERM');
  // The group may outlive the leader, so the follow-up SIGKILL goes to the group either way.
  const timer = setTimeout(() => signalGroup(pid, 'SIGKILL'), graceMs);
  timer.unref();
}

/** Kills `child`'s tree when `signal` aborts; the listener goes away when the child exits. */
export function killTreeOnAbort(signal: AbortSignal, child: ChildProcess): void {
  const onAbort = (): void => killProcessTree(child);
  if (signal.aborted) {
    onAbort();
    return;
  }
  signal.addEventListener('abort', onAbort, { once: true });
  child.once('exit', () => signal.removeEventListener('abort', onAbort));
}
