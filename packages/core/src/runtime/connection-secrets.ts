import { serverHops, type ConnectionConfig } from '@suite/contracts';

import type { CoreServices } from '../services';
import { runtimeInternals } from './internals';
import { unseal } from './sealed';

// What an error from a connection could echo, to scrub from it before it leaves the core: the AI context's error part
// (WP 5.16 plan §3.3.2, approval change 3) and an agent's error over the MCP bridge (WP 5.18, review of #477). The core
// reads it from the connection's config and secrets; nothing here keeps or logs it.

/**
 * The connection's user, host and password, each SSH hop's user and host (and alias; a saved Server's route's when
 * it tunnels through one), and the pre-connect command's user and password while it is open. The password is the open session's, else the stored one.
 */
export async function connectionSecrets(
  core: Pick<CoreServices, 'store' | 'connections' | 'main'>,
  config: ConnectionConfig,
): Promise<string[]> {
  const values: (string | null | undefined)[] = [config.user, config.host];
  const server = config.sshServerId ? core.store.servers.get(config.sshServerId) : null;
  for (const hop of server ? serverHops(server) : (config.ssh?.hops ?? []))
    values.push(hop.user, hop.host, hop.alias);
  let password: string | null = null;
  try {
    const runtime = runtimeInternals(core).connections.ready(config.id);
    password = unseal(runtime.password);
    values.push(runtime.preConnect?.user(), runtime.preConnect?.password());
  } catch {
    // Not open: the stored password, if there is one.
  }
  const stored = password === null ? core.store.secrets.get(config.id, 'dbPassword') : null;
  if (stored)
    password = await core.main.main.secrets
      .decrypt({ ciphertext: stored.ciphertext })
      .then(({ plaintext }) => plaintext)
      .catch(() => null);
  values.push(password);
  return values.filter((value): value is string => typeof value === 'string' && value !== '');
}
