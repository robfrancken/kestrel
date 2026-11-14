import type { PrincipalAttributeSpec, SecurityCapabilities, SecurityTemplateSpec } from '@suite/contracts';

// What the mock's server drivers can do with accounts and privileges (WP 5.11 PR 1, K3), as the Postgres 18,
// MySQL 8.4 and MariaDB 11.8 drivers declare it in `capabilities.security`. A copy: the mock runs in a browser and
// can't import the drivers.

const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
];

export const POSTGRES_SECURITY: SecurityCapabilities = {
  hosts: false,
  attributes: [
    { key: 'superuser', label: 'Superuser', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'createdb', label: 'Create databases', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'createrole', label: 'Create roles', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'inherit', label: 'Inherit privileges', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'replication', label: 'Replication', kind: 'boolean', principals: ['role', 'user'] },
    {
      key: 'ignoresRowSecurity',
      label: 'Bypass row security',
      kind: 'boolean',
      principals: ['role', 'user'],
    },
    {
      key: 'connectionLimit',
      label: 'Connection limit',
      kind: 'integer',
      principals: ['user'],
      min: -1,
      unlimited: -1,
    },
    { key: 'validUntil', label: 'Password valid until', kind: 'timestamp', principals: ['user'] },
  ],
  membership: { admin: true, inherit: true, set: true },
  config: true,
  dropOwned: true,
  privileges: [
    { on: 'database', privileges: ['CONNECT', 'CREATE', 'TEMPORARY'] },
    { on: 'schema', privileges: ['USAGE', 'CREATE'] },
    { on: 'schemaObjects', privileges: [...TABLE_PRIVILEGES, 'USAGE'] },
    { on: 'table', privileges: TABLE_PRIVILEGES },
    { on: 'view', privileges: TABLE_PRIVILEGES },
    { on: 'sequence', privileges: ['USAGE', 'SELECT', 'UPDATE'] },
  ],
  templates: [
    {
      id: 'readOnly',
      label: 'Read-only app user',
      scope: 'schema',
      createsUser: true,
      grants: [
        { on: 'database', privileges: ['CONNECT'] },
        { on: 'schema', privileges: ['USAGE'] },
        { on: 'schemaObjects', privileges: ['SELECT'] },
      ],
    },
    {
      id: 'readWrite',
      label: 'Read/write app user',
      scope: 'schema',
      createsUser: true,
      grants: [
        { on: 'database', privileges: ['CONNECT'] },
        { on: 'schema', privileges: ['USAGE'] },
        { on: 'schemaObjects', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'] },
      ],
    },
    {
      id: 'migration',
      label: 'Migration user',
      scope: 'schema',
      createsUser: true,
      grants: [
        { on: 'database', privileges: ['CONNECT', 'TEMPORARY'] },
        { on: 'schema', privileges: ['USAGE', 'CREATE'] },
        { on: 'schemaObjects', privileges: [...TABLE_PRIVILEGES, 'USAGE'] },
      ],
    },
  ],
};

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

/** A MySQL resource limit, where 0 means no limit, up to `max` (an unsigned int; a password's lifetime a smallint). */
const limit = (key: string, label: string, max = 4_294_967_295): PrincipalAttributeSpec => ({
  key,
  label,
  kind: 'integer',
  principals: ['user'],
  min: 0,
  max,
  unlimited: 0,
});

/** The presets every MySQL-family server has, granted on one database (`db.*`). */
const MYSQL_PRESETS: SecurityTemplateSpec[] = [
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

function mysqlFamily(flavor: 'mysql' | 'mariadb'): SecurityCapabilities {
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
        choices: mysql ? ['caching_sha2_password'] : ['mysql_native_password', 'ed25519'],
      },
      limit('maxQueriesPerHour', 'Queries per hour'),
      limit('maxUpdatesPerHour', 'Updates per hour'),
      limit('maxConnectionsPerHour', 'Connections per hour'),
      limit('maxUserConnections', 'Simultaneous connections'),
      // Not `passwordLifetimeDays`: the drivers' conformance group takes any key with "pass" in it for a password.
      limit('expiresAfterDays', 'Password lifetime (days)', 65_535),
    ],
    membership: { admin: true, inherit: false, set: false },
    config: false,
    dropOwned: false,
    privileges: [
      { on: 'global', privileges: [...DATABASE_PRIVILEGES, ...SERVER_PRIVILEGES, ...admin] },
      { on: 'database', privileges: DATABASE_PRIVILEGES },
      {
        on: 'table',
        privileges: [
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
        ],
      },
      { on: 'view', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SHOW VIEW', 'DROP'] },
    ],
    templates: [
      ...MYSQL_PRESETS,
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

export const MYSQL_SECURITY = mysqlFamily('mysql');
export const MARIADB_SECURITY = mysqlFamily('mariadb');
