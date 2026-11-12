import type { DriverCapabilities } from '@suite/contracts';
import type { ServerInfo } from '@suite/driver-api';

import { flavorOf, type Flavor } from './flavor';

// `capabilitiesFor` (WP 1.2 item 1): MariaDB 10.5 added INSERT/DELETE … RETURNING; MySQL has none. The server
// activity features (WP 5.10) read catalog views every supported version has, falling back where an account can't.

const MARIADB_RETURNING = 100500;

export function staticCapabilities(
  flavor: Flavor,
  returning: DriverCapabilities['returning'],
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
    features: ['processList', 'locks', 'killProcess', 'serverStatus', 'serverVariables'],
  };
}

/** Whether MariaDB's INSERT/DELETE … RETURNING is available. */
export function hasReturning(flavor: Flavor, versionNumber: number | null): boolean {
  return flavor === 'mariadb' && (versionNumber ?? 0) >= MARIADB_RETURNING;
}

export function mysqlCapabilitiesFor(server: ServerInfo, fallback: Flavor = 'mysql'): DriverCapabilities {
  const flavor = flavorOf(server, fallback);
  return staticCapabilities(flavor, hasReturning(flavor, server.versionNumber) ? 'insertDelete' : 'none');
}
