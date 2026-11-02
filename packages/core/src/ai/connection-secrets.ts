import type { ConnectionConfig } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import { unseal } from '../runtime/sealed';
import type { CoreServices } from '../services';

// What an error from a connection could echo, to scrub from the error part of an AI context (WP 5.16 plan §3.3.2,
// approval change 3). The core reads it from the connection's config and secrets; the renderer never sends it, and
// nothing here keeps or logs it. MCP's own list (mcp-bridge/database/read.ts, `secretsOf`) has no SSH hops yet.

/**
 * The connection's user, host and password, each SSH hop's user and host (and alias), and the pre-connect command's
 * user and password while it is open. The password is the open session's, else the stored one.
 */
export async function connectionSecrets(
  core: Pick<CoreServices, 'store' | 'connections' | 'main'>,
  config: ConnectionConfig,
): Promise<string[]> {
  const values: (string | null | undefined)[] = [config.user, config.host];
  for (const hop of config.ssh?.hops ?? []) values.push(hop.user, hop.host, hop.alias);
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
