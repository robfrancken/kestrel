import type { DriverCapabilities, DriverFeature } from '@suite/contracts';
import type { ServerInfo } from '@suite/driver-api';

import { canAnalyze } from './explain';
import { flavorOf, type Flavor } from './flavor';

// `capabilitiesFor` (WP 1.2 item 1): MariaDB 10.5 added INSERT/DELETE … RETURNING; MySQL has none. WP 5.9: EXPLAIN
// FORMAT=JSON plans on every version; MySQL analyses a statement from 8.0.18, MariaDB on every version.

const MARIADB_RETURNING = 100500;

/**
 * The optional features. Without a server version (the static info) MySQL is taken to be the oldest it may be, so it
 * doesn't offer ANALYZE.
 */
export function featuresFor(flavor: Flavor, versionNumber: number | null): DriverFeature[] {
  return canAnalyze(flavor, versionNumber) ? ['explainPlan', 'explainAnalyze'] : ['explainPlan'];
}

export function staticCapabilities(
  flavor: Flavor,
  returning: DriverCapabilities['returning'],
  versionNumber: number | null = null,
): DriverCapabilities {
  return {
    schemas: false,
    multipleDatabases: true,
    databaseSwitchInSession: true,
    transactionalDdl: false,
    returning,
    cancel: true,
    explain: true,
    columnReorder: true,
    objectKinds:
      flavor === 'mariadb'
        ? ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'sequence', 'index']
        : ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'index'],
    backup:
      flavor === 'mariadb'
        ? { kind: 'external', dump: ['mariadb-dump', 'mysqldump'], restore: ['mariadb', 'mysql'] }
        : { kind: 'external', dump: ['mysqldump'], restore: ['mysql'] },
    identifierMaxLength: 64,
    features: featuresFor(flavor, versionNumber),
  };
}

/** Whether MariaDB's INSERT/DELETE … RETURNING is available. */
export function hasReturning(flavor: Flavor, versionNumber: number | null): boolean {
  return flavor === 'mariadb' && (versionNumber ?? 0) >= MARIADB_RETURNING;
}

export function mysqlCapabilitiesFor(server: ServerInfo, fallback: Flavor = 'mysql'): DriverCapabilities {
  const flavor = flavorOf(server, fallback);
  return staticCapabilities(
    flavor,
    hasReturning(flavor, server.versionNumber) ? 'insertDelete' : 'none',
    server.versionNumber,
  );
}
