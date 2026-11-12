import {
  serverHops,
  sshRouteConflict,
  suiteError,
  type ConnectionConfig,
  type ServerSecretKey,
} from '@suite/contracts';

import type { OriginPort } from '../services';
import type { AppStore } from '../store/types';
import type { RuntimeSecretBroker } from './secrets';
import type { TunnelRequest } from './tunnel';

// 2.55.0: a connection can tunnel through a saved Server (`sshServerId`) instead of its own hops. Open, test and the
// egress ledger take the Server's route from here, and its hops sign in with the Server's own secrets through the
// broker's Server path, so none of them is ever copied into the connection.

type Route = Pick<ConnectionConfig, 'ssh' | 'sshServerId'>;

/** Refuses a connection with its own hops and a Server (`sshRouteConflict`), as INVALID_INPUT. */
export function refuseSshRouteConflict(config: Route): void {
  const conflict = sshRouteConflict(config);
  if (conflict) throw suiteError('INVALID_INPUT', conflict, { data: { field: 'sshServerId' } });
}

/**
 * The config with its Server's route as `ssh` (the jump hosts, then the Server); unchanged without a Server. NOT_FOUND
 * when the Server is gone: the connection never falls back to connecting directly.
 */
export function withServerRoute<T extends Route>(config: T, servers: Pick<AppStore['servers'], 'get'>): T {
  if (!config.sshServerId) return config;
  const server = servers.get(config.sshServerId);
  if (!server) throw suiteError('NOT_FOUND', 'The SSH server this connection goes through was removed');
  return { ...config, ssh: { hops: serverHops(server) } };
}

/** The secret a hop of a Server's route asks for: the Server's own for the last hop, else the jump host's. */
export function serverSecretKey(hop: number, last: number, kind: 'password' | 'passphrase'): ServerSecretKey {
  if (hop === last) return kind;
  return kind === 'password' ? `hopPassword:${hop}` : `hopPassphrase:${hop}`;
}

/**
 * A tunnel's getSecret for a route through a Server (after `withServerRoute`): the Server's secrets, stored or asked
 * for under the Server's policy. Null without a Server, for the caller's own connection secrets.
 */
export function serverRouteSecret(
  secrets: Pick<RuntimeSecretBroker, 'getForServer'>,
  route: Route,
  origin: OriginPort,
  signal?: AbortSignal,
): TunnelRequest['getSecret'] | null {
  const serverId = route.sshServerId;
  if (!serverId) return null;
  const last = (route.ssh?.hops.length ?? 1) - 1;
  return (hop, kind) => secrets.getForServer(serverId, serverSecretKey(hop, last, kind), origin, signal);
}
