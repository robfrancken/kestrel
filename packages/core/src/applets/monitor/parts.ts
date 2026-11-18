import { notImplemented } from '#core/services';
import type { MonitorRemote } from './seams';

// Monitor applet design §7: the remote reads (WP 16.3) are built beside this service. They register here when they
// land; until then a check fails closed with UNSUPPORTED naming the work package, and the Server shows that error.
// The log pipeline (WP 16.4) needs no registration: it is shared core (packages/core/src/logs/), imported directly.

const unread = (): Promise<never> => Promise.reject(notImplemented('Monitor reads', '16.3'));
const PENDING_REMOTE: MonitorRemote = {
  access: unread,
  cycle: unread,
  updates: unread,
  discover: unread,
  inventory: unread,
  watcher: unread,
};

let remote: MonitorRemote = PENDING_REMOTE;

/** WP 16.3 registers the remote reads. Returns the function that puts the previous back (for tests). */
export function setMonitorRemote(next: MonitorRemote): () => void {
  const previous = remote;
  remote = next;
  return () => {
    remote = previous;
  };
}

export const monitorRemote = (): MonitorRemote => remote;
