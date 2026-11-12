import type { ServerInfo } from '@suite/driver-api';

// Flavour and version from `@@version` / `@@version_comment` (WP 1.2 item 2). MariaDB reports e.g.
// '11.8.3-MariaDB-ubu2404', and older proxies prefix '5.5.5-' to keep MySQL clients happy.

export type Flavor = 'mysql' | 'mariadb';

/** major × 10000 + minor × 100 + patch, e.g. 8.0.43 → 80043, 10.11.14 → 101114. */
export function parseVersionNumber(version: string): number | null {
  const match = /^(?:5\.5\.5-)?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
}

export function detectFlavor(
  version: string,
  comment: string,
): { flavor: Flavor; versionNumber: number | null } {
  const flavor: Flavor = /mariadb/i.test(version) || /mariadb/i.test(comment) ? 'mariadb' : 'mysql';
  return { flavor, versionNumber: parseVersionNumber(version) };
}

/** Where Amazon RDS and Aurora install the server (WP 5.10, K2): their `@@basedir`. */
const RDS_BASEDIR = /^\/rdsdbbin\//;

/** `basedir` is `@@basedir`, which tells RDS and Aurora, where Dialect.kill calls the service's procedures. */
export function serverInfoFor(version: string, comment: string, basedir = ''): ServerInfo {
  const { flavor, versionNumber } = detectFlavor(version, comment);
  return { version, versionNumber, flavor, managed: RDS_BASEDIR.test(basedir) ? 'rds' : null };
}

/** The flavour of a ServerInfo, or `fallback` when it's unknown. */
export function flavorOf(server: ServerInfo | null, fallback: Flavor): Flavor {
  return server?.flavor === 'mariadb' || server?.flavor === 'mysql' ? server.flavor : fallback;
}
