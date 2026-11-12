import type { PrincipalAttributeSpec, SecurityCapabilities, SecurityTemplateSpec } from '@suite/contracts';

import type { Flavor } from '../flavor';

// What the MySQL and MariaDB driver can do with accounts and privileges (WP 5.11 plan §4, K3), for the server it is
// connected to. Accounts are user@host (a MariaDB role has no host); resource limits are 0 for no limit; a password's
// lifetime is days, 0 for never and null for the server's default_password_lifetime. MySQL 8.4 turns
// mysql_native_password off by default and 9.0 removes it. The mock core keeps a copy for MySQL 8.4 and MariaDB 11.8
// (packages/mock-core/src/fixtures/security.ts).

const NATIVE_OFF_SINCE = 80400;
/** max_questions and the other limits are unsigned ints. */
const LIMIT_MAX = 4_294_967_295;
/** password_lifetime is a smallint unsigned. */
export const LIFETIME_MAX = 65_535;

const DATABASE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'DROP',
  'ALTER',
  'INDEX',
  'REFERENCES',
  'CREATE TEMPORARY TABLES',
  'LOCK TABLES',
  'EXECUTE',
  'CREATE VIEW',
  'SHOW VIEW',
  'CREATE ROUTINE',
  'ALTER ROUTINE',
  'EVENT',
  'TRIGGER',
  'ALL PRIVILEGES',
];

const SERVER_PRIVILEGES = [
  'PROCESS',
  'RELOAD',
  'SHOW DATABASES',
  'CREATE USER',
  'FILE',
  'SHUTDOWN',
  'REPLICATION SLAVE',
];

const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'DROP',
  'ALTER',
  'INDEX',
  'REFERENCES',
  'CREATE VIEW',
  'SHOW VIEW',
  'TRIGGER',
  'ALL PRIVILEGES',
];

/** The resource limits: attribute key, its CREATE/ALTER USER keyword and its label. 0 means no limit. */
export const LIMITS = [
  ['maxQueriesPerHour', 'MAX_QUERIES_PER_HOUR', 'Queries per hour'],
  ['maxUpdatesPerHour', 'MAX_UPDATES_PER_HOUR', 'Updates per hour'],
  ['maxConnectionsPerHour', 'MAX_CONNECTIONS_PER_HOUR', 'Connections per hour'],
  ['maxUserConnections', 'MAX_USER_CONNECTIONS', 'Simultaneous connections'],
] as const;

const limit = (key: string, label: string, max: number): PrincipalAttributeSpec => ({
  key,
  label,
  kind: 'integer',
  principals: ['user'],
  min: 0,
  max,
  unlimited: 0,
});

/** The presets every MySQL-family server has, granted on one database (`db.*`). */
const PRESETS: SecurityTemplateSpec[] = [
  {
    id: 'readOnly',
    label: 'Read-only app user',
    scope: 'database',
    createsUser: true,
    grants: [{ on: 'database', privileges: ['SELECT', 'SHOW VIEW'] }],
  },
  {
    id: 'readWrite',
    label: 'Read/write app user',
    scope: 'database',
    createsUser: true,
    grants: [
      { on: 'database', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SHOW VIEW', 'EXECUTE'] },
    ],
  },
  {
    id: 'migration',
    label: 'Migration user',
    scope: 'database',
    createsUser: true,
    grants: [{ on: 'database', privileges: ['ALL PRIVILEGES'] }],
  },
];

const bundle = (id: string, label: string, privileges: string[]): SecurityTemplateSpec => ({
  id,
  label,
  scope: 'server',
  createsUser: false,
  grants: [{ on: 'global', privileges }],
});

/** The plugins that sign in as the operating-system user of the same name, over the local socket: no password. */
export const SOCKET_PLUGINS: readonly string[] = ['auth_socket', 'unix_socket'];

/** The authentication plugins an account can be created with. */
export function pluginsOf(flavor: Flavor, version: number | null): string[] {
  if (flavor === 'mariadb') return ['mysql_native_password', 'ed25519', 'unix_socket'];
  return (version ?? 0) >= NATIVE_OFF_SINCE
    ? ['caching_sha2_password', 'auth_socket']
    : ['caching_sha2_password', 'mysql_native_password', 'auth_socket'];
}

export function securityCapabilitiesMysql(flavor: Flavor, version: number | null): SecurityCapabilities {
  const mysql = flavor === 'mysql';
  const admin = mysql
    ? ['BACKUP_ADMIN', 'CONNECTION_ADMIN', 'ROLE_ADMIN', 'SYSTEM_VARIABLES_ADMIN', 'CREATE ROLE', 'DROP ROLE']
    : ['BINLOG MONITOR', 'CONNECTION ADMIN', 'SLAVE MONITOR', 'READ_ONLY ADMIN'];
  return {
    hosts: true,
    attributes: [
      {
        key: 'plugin',
        label: 'Authentication plugin',
        kind: 'select',
        principals: ['user'],
        choices: pluginsOf(flavor, version),
      },
      ...LIMITS.map(([key, , label]) => limit(key, label, LIMIT_MAX)),
      // Not `passwordLifetimeDays`: the conformance group takes any attribute key with "pass" in it for a password.
      limit('expiresAfterDays', 'Password lifetime (days)', LIFETIME_MAX),
    ],
    membership: { admin: true, inherit: false, set: false },
    config: false,
    dropOwned: false,
    privileges: [
      { on: 'global', privileges: [...DATABASE_PRIVILEGES, ...SERVER_PRIVILEGES, ...admin] },
      { on: 'database', privileges: DATABASE_PRIVILEGES },
      { on: 'table', privileges: TABLE_PRIVILEGES },
      { on: 'view', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SHOW VIEW', 'DROP'] },
    ],
    templates: [
      ...PRESETS,
      bundle('backupAdmin', 'Backup admin', [
        'SELECT',
        'SHOW VIEW',
        'LOCK TABLES',
        'EVENT',
        'TRIGGER',
        'RELOAD',
        'PROCESS',
        ...(mysql ? ['BACKUP_ADMIN'] : ['BINLOG MONITOR']),
      ]),
      bundle('processAdmin', 'Process admin', ['PROCESS', mysql ? 'CONNECTION_ADMIN' : 'CONNECTION ADMIN']),
      bundle('userAdmin', 'User admin', ['CREATE USER', 'RELOAD', ...(mysql ? ['ROLE_ADMIN'] : [])]),
      bundle('monitorAdmin', 'Monitor admin', [
        'PROCESS',
        'SHOW DATABASES',
        ...(mysql ? [] : ['SLAVE MONITOR']),
      ]),
    ],
  };
}
