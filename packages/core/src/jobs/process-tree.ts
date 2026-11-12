import type { ChildProcess, SpawnOptions } from 'node:child_process';

import { cancelSignal, currentSandbox, spawn } from '#core/util/host';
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
 * Kills `child` and its descendants: SIGTERM to the process group (SIGINT from a Flatpak, which flatpak-spawn passes on
 * to the host program's group: cancelSignal), then SIGKILL after `graceMs` if it hasn't exited. On Windows,
 * `taskkill /T /F`.
 */
export function killProcessTree(child: ChildProcess, graceMs = 500): void {
  if (child.pid !== undefined) killPidTree(child.pid, graceMs);
}

/** `taskkill /T /F`: Windows has no process groups to signal. */
function taskkill(pid: number): void {
  spawn(windowsSystemProgram('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
    stdio: 'ignore',
    windowsHide: true,
  }).on('error', () => undefined);
}

/** killProcessTree by pid, for a process group this core didn't spawn (a site's re-adopted process). */
export function killPidTree(pid: number, graceMs = 500): void {
  if (isWindows) {
    taskkill(pid);
    return;
  }
  signalGroup(pid, cancelSignal(currentSandbox()));
  // The group may outlive the leader, so the follow-up SIGKILL goes to the group either way.
  const timer = setTimeout(() => signalGroup(pid, 'SIGKILL'), graceMs);
  timer.unref();
}

/**
 * killPidTree with no grace and no timer: SIGKILL to the process group now (POSIX), or taskkill started (Windows). For
 * a process that must not outlive a core about to exit, where a timer would never fire.
 */
export function killPidTreeNow(pid: number): void {
  if (isWindows) taskkill(pid);
  else signalGroup(pid, 'SIGKILL');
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
