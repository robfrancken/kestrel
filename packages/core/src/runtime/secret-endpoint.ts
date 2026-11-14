import type { ConnectionConfig, DriverInfo } from '@suite/contracts';

import { canonicalJson } from '../util/canonical';

/** What decides where a connection's secrets go. */
export type SecretEndpointFields = Pick<
  ConnectionConfig,
  'engine' | 'host' | 'port' | 'socketPath' | 'ssl' | 'ssh' | 'sshServerId' | 'options' | 'tunnel' | 'auth'
>;

/**
 * Where a connection sends its secrets: the engine, host, port, socket, TLS mode, each SSH hop's alias, host, port
 * and user, the saved Server it tunnels through (2.55.0: through it, `localhost` is the Server's), every option the driver doesn't declare as a file, and the whole cloud tunnel and sign-in (WP 5.19: the
 * kind, target, remote end, region, profile, kubeconfig, context, namespace, key id, tenant, client and method). A
 * saved connection's own secrets fill only a draft with the same endpoint, so a test of an edited draft never sends
 * them somewhere new (fix/test-secret-endpoint). The name, database, user and the paths of key and certificate files
 * don't move them.
 */
export function secretEndpoint(config: SecretEndpointFields, info: Pick<DriverInfo, 'fields'>): string {
  const files = new Set(info.fields.filter((field) => field.kind === 'file').map((field) => field.key));
  const options = Object.fromEntries(
    Object.entries(config.options).filter(([key]) => !files.has(`options.${key}`)),
  );
  return canonicalJson([
    config.engine,
    config.host,
    config.port,
    config.socketPath,
    config.ssl.mode,
    config.ssh?.hops.map((hop) => [hop.alias, hop.host, hop.port, hop.user]) ?? null,
    options,
    config.tunnel ?? null,
    config.auth ?? null,
    // Only when set, so a fingerprint taken before 2.55.0 stays the same.
    ...(config.sshServerId ? [config.sshServerId] : []),
  ]);
}
