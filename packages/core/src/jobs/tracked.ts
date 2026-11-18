import type { Logger } from '#core/services';
import type { TrackedProcesses } from '#core/store/types';
import { processIdentity, sameProcess, type ProcessIdentity } from './identity';
import { killPidTree } from './process-tree';

// Cloud tunnels plan §3.4.1: the children the core started and must not outlive (a cloud tunnel's tool, an external
// driver's host) have a row in tracked_processes while they run. A core killed with SIGKILL leaves its rows, and the
// next start kills each recorded pid that is still that process. A pid the system handed to another program since is
// left alone.

export type { TrackedProcess, TrackedProcessKind, TrackedProcesses } from '#core/store/types';

export interface KillLeftoversDeps {
  tracked: TrackedProcesses;
  platform: NodeJS.Platform;
  logger: Logger;
  /** Test seams. */
  identity?: (pid: number) => Promise<ProcessIdentity | null>;
  killTree?: (pid: number) => void;
}

/**
 * Kills the tree of each recorded pid while `sameProcess` holds, then drops every row it found (not rows added since,
 * by a tunnel that started meanwhile). Gives how many it killed. Startup runs it in the background: on Windows each
 * identity is a PowerShell call.
 */
export async function killLeftovers(deps: KillLeftoversDeps): Promise<number> {
  const identity = deps.identity ?? ((pid: number) => processIdentity(pid, deps.platform));
  const killTree = deps.killTree ?? ((pid: number) => killPidTree(pid));
  let killed = 0;
  for (const row of deps.tracked.list()) {
    const live = await identity(row.pid).catch(() => null);
    if (sameProcess(row, live)) {
      killTree(row.pid);
      killed++;
    }
    deps.tracked.remove(row.owner, row.pid);
  }
  if (killed > 0) deps.logger.info('Killed processes a previous run left behind', { killed });
  return killed;
}
