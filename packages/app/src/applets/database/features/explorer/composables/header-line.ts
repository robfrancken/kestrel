import type { ConnectionConfig } from '@suite/contracts';

/** The first SSH hop's name (alias or host), or null for a direct connection. */
export function routeHop(config: Pick<ConnectionConfig, 'ssh'>): string | null {
  const hops = config.ssh?.hops ?? [];
  if (hops.length === 0) return null;
  return hops[0]?.alias || hops[0]?.host || '';
}

/**
 * The header's detail line: server version, what the connection points at (the file for SQLite, else the host)
 * and the route when it goes through SSH. Parts that are unknown are left out, so no separator dangles.
 */
export function headerLine(
  version: string,
  config: Pick<ConnectionConfig, 'host' | 'file' | 'ssh'>,
  labels: { via: (hop: string) => string; separator: string },
): string {
  const hop = routeHop(config);
  return [version, config.file || config.host, hop === null ? '' : labels.via(hop)]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(` ${labels.separator} `);
}
