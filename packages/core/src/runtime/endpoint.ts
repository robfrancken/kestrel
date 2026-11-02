import type { ConnectionConfig } from '@suite/contracts';

// Where a connection reaches: connections.save (spec 02 §5.4) and sync (WP 5.20 plan §3.5) both end a connection's
// egress rules when it changes, and sync carries a sealed secrets block over only while it stays the same (PR 5).

export interface Endpoint {
  host: ConnectionConfig['host'];
  port: ConnectionConfig['port'];
  /** Absent from a portable connection: this computer's own. */
  socketPath?: ConnectionConfig['socketPath'];
  ssh: unknown;
}

/** Whether a saved connection now reaches a different host: its egress rule no longer fits. */
export const endpointChanged = (before: Endpoint, after: Endpoint): boolean =>
  before.host !== after.host ||
  before.port !== after.port ||
  (before.socketPath ?? null) !== (after.socketPath ?? null) ||
  JSON.stringify(before.ssh) !== JSON.stringify(after.ssh);
