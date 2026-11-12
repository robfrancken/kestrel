import {
  endpointData,
  isSuiteError,
  SuiteErrorException,
  toPlainSuiteError,
  type ConnectionConfig,
} from '@suite/contracts';

// Where a connection reaches: connections.save (spec 02 §5.4) and sync (WP 5.20 plan §3.5) both end a connection's
// egress rules when it changes, and sync carries a sealed secrets block over only while it stays the same (PR 5).

export interface Endpoint {
  host: ConnectionConfig['host'];
  port: ConnectionConfig['port'];
  /** Absent from a portable connection: this computer's own. */
  socketPath?: ConnectionConfig['socketPath'];
  ssh: unknown;
  /** 2.55.0: the saved Server it tunnels through. */
  sshServerId?: ConnectionConfig['sshServerId'];
}

/** Whether a saved connection now reaches a different host: its egress rule no longer fits. */
export const endpointChanged = (before: Endpoint, after: Endpoint): boolean =>
  before.host !== after.host ||
  before.port !== after.port ||
  (before.socketPath ?? null) !== (after.socketPath ?? null) ||
  JSON.stringify(before.ssh) !== JSON.stringify(after.ssh) ||
  (before.sshServerId ?? null) !== (after.sshServerId ?? null);

/**
 * A connect's CONNECTION_REFUSED or CONNECTION_TIMEOUT naming where it went (02 §5.az): the host and port the
 * connection was saved with (pass its driver's default port when it has none), never a tunnel's local end. A connect
 * to a socket (`socketPath`, without a tunnel) names neither (review of #561). Anything else is passed on as is; the
 * named copy keeps the original's cause and stack, for the log.
 */
export function withEndpoint(
  error: unknown,
  target: Pick<Endpoint, 'host' | 'port' | 'socketPath'>,
  tunneled: boolean,
): unknown {
  if (!isSuiteError(error) || (error.code !== 'CONNECTION_REFUSED' && error.code !== 'CONNECTION_TIMEOUT'))
    return error;
  if (target.socketPath && !tunneled) return error;
  const named = endpointData(target.host, target.port);
  if (Object.keys(named).length === 0) return error;
  const plain = toPlainSuiteError(error);
  const copy = new SuiteErrorException({ ...plain, data: { ...plain.data, ...named } });
  if (error instanceof Error) {
    if (error.cause !== undefined) copy.cause = error.cause;
    if (error.stack !== undefined) copy.stack = error.stack;
  }
  return copy;
}
