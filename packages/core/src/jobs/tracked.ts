import type { Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import { processIdentity, sameProcess, type ProcessIdentity } from './identity';
import { killPidTree } from './process-tree';

// Child processes that could outlive a killed core (WP 5.1 PR 6 Step 6, WP 5.19 §3.4.1): an external driver that
// ignores its stdin's end, a cloud tunnel. Each is recorded with the identity the OS gave it after the start, and the
// next start kills a recorded pid's tree only while it is still that program, started at that time. A pid the OS has
// handed to another program since is never touched.

export interface TrackedDeps {
  store: Pick<AppStore, 'trackedProcesses'>;
  logger: Logger;
  /** The pid's identity now, or null when it is gone (`processIdentity` on this platform). */
  identity?: (pid: number) => Promise<ProcessIdentity | null>;
  /** Kills a pid's process tree (`killPidTree`). */
  kill?: (pid: number) => void;
}

const identityNow = (deps: TrackedDeps) => deps.identity ?? ((pid: number) => processIdentity(pid, process.platform));

/**
 * Records `pid` under `owner` with its identity now, and answers the function that forgets it (call it once the
 * child has exited, or been stopped). A child already gone isn't recorded.
 */
export async function trackProcess(deps: TrackedDeps, owner: string, pid: number): Promise<() => void> {
  const identity = await identityNow(deps)(pid).catch(() => null);
  if (identity === null) return () => undefined;
  deps.store.trackedProcesses.add({
    owner,
    pid,
    program: identity.program,
    startedAt: identity.startedAt.toISOString(),
  });
  return () => deps.store.trackedProcesses.remove(owner, pid);
}

/**
 * Kills every recorded process that is still the one recorded, and forgets every row: run once at start, in the
 * background (a Windows lookup is a PowerShell call). Answers how many it killed.
 */
export async function killLeftovers(deps: TrackedDeps): Promise<number> {
  const kill = deps.kill ?? ((pid: number) => killPidTree(pid));
  let killed = 0;
  for (const row of deps.store.trackedProcesses.list()) {
    const live = await identityNow(deps)(row.pid).catch(() => null);
    if (sameProcess(row, live)) {
      kill(row.pid);
      killed++;
      deps.logger.info('Stopped a process left over from the last run', { owner: row.owner, pid: row.pid });
    }
    deps.store.trackedProcesses.remove(row.owner, row.pid);
  }
  return killed;
}
