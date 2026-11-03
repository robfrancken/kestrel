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
}

/** Whether a saved connection now reaches a different host: its egress rule no longer fits. */
export const endpointChanged = (before: Endpoint, after: Endpoint): boolean =>
  before.host !== after.host ||
  before.port !== after.port ||
  (before.socketPath ?? null) !== (after.socketPath ?? null) ||
  JSON.stringify(before.ssh) !== JSON.stringify(after.ssh);

/**
 * A connect's CONNECTION_REFUSED or CONNECTION_TIMEOUT naming where it went (02 §5.az): the host and port the
 * connection was saved with (its driver's default port when it has none), never a tunnel's local end. Anything else
 * is passed on as is.
 */
export function withEndpoint(error: unknown, host: string | null, port: number | null): unknown {
  if (!isSuiteError(error) || (error.code !== 'CONNECTION_REFUSED' && error.code !== 'CONNECTION_TIMEOUT'))
    return error;
  const named = endpointData(host, port);
  if (Object.keys(named).length === 0) return error;
  const plain = toPlainSuiteError(error);
  return new SuiteErrorException({ ...plain, data: { ...plain.data, ...named } });
}
