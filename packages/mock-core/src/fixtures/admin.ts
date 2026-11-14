import type {
  DbPrincipal,
  PrivilegeGrant,
  ServerLock,
  ServerProcess,
  ServerVariable,
} from '@suite/contracts';

import type { MockEngine } from './engines';

// What the server-side views show for WP 4.1's admin namespaces (WPs 5.10 and 5.11): other clients' sessions, one
// blocked by another, their locks, a few variables, and accounts with their grants. SQLite has none of these.

export type ServerEngine = Exclude<MockEngine, 'sqlite'>;

/** Other clients' sessions; startedSecondsAgo becomes the start times. */
export const OTHER_PROCESSES: (Omit<
  ServerProcess,
  'backendStartedAt' | 'queryStartedAt' | 'durationMs' | 'own' | 'queryTruncated'
> & {
  startedSecondsAgo: number;
})[] = [
  {
    id: '4101',
    user: 'shop_app',
    database: 'shop',
    clientAddress: '10.0.4.17',
    applicationName: 'checkout',
    state: 'idleInTransaction',
    query: "UPDATE orders SET status = 'paid' WHERE id = 9001",
    startedSecondsAgo: 95,
    wait: null,
    blockedBy: [],
    background: false,
  },
  {
    id: '4102',
    user: 'shop_app',
    database: 'shop',
    clientAddress: '10.0.4.18',
    applicationName: 'fulfilment',
    state: 'waiting',
    query: "UPDATE orders SET status = 'shipped' WHERE id = 9001",
    startedSecondsAgo: 41,
    wait: 'Lock: transactionid',
    blockedBy: ['4101'],
    background: false,
  },
  {
    id: '4103',
    user: 'reporting',
    database: 'shop',
    clientAddress: '10.0.9.2',
    applicationName: 'metabase',
    state: 'idle',
    query: 'SELECT count(*) FROM customers',
    startedSecondsAgo: 600,
    wait: null,
    blockedBy: [],
    background: false,
  },
  {
    id: '17',
    user: null,
    database: null,
    clientAddress: null,
    applicationName: 'autovacuum launcher',
    state: 'other',
    query: null,
    startedSecondsAgo: 86_400,
    wait: 'AutoVacuumMain',
    blockedBy: [],
    background: true,
  },
];

/** The account whose sessions only a superuser may end. */
export const SUPERUSER: Record<ServerEngine, string> = {
  postgres: 'postgres',
  mysql: 'root',
  mariadb: 'root',
};

/**
 * The account per engine that lacks the privilege to see other accounts' sessions, and that privilege (WP 5.10 K1):
 * MySQL lists only its own threads to it.
 */
export const LIMITED_ACCOUNT: Record<ServerEngine, { user: string; privilege: string } | null> = {
  postgres: null,
  mysql: { user: 'shop_app', privilege: 'PROCESS' },
  mariadb: null,
};

/**
 * The account per engine that can't read the account tables, and the privilege it lacks (WP 5.11 K2): MySQL lists it
 * only its own account and grants.
 */
export const LIMITED_ACCOUNTS_LIST: Record<ServerEngine, { user: string; privilege: string } | null> = {
  postgres: null,
  mysql: { user: 'shop_app', privilege: 'SELECT on mysql.user' },
  mariadb: null,
};

/** The privilege a kill of a superuser's session needs, as the engine names it. */
export const KILL_PRIVILEGE: Record<ServerEngine, string> = {
  postgres: 'superuser',
  mysql: 'CONNECTION_ADMIN',
  mariadb: 'CONNECTION ADMIN',
};

export function fixtureLocks(engine: ServerEngine): ServerLock[] {
  const orders = {
    connectionId: '',
    database: 'shop',
    schema: engine === 'postgres' ? 'public' : null,
    name: 'orders',
  };
  return engine === 'postgres'
    ? [
        {
          processId: '4101',
          lockType: 'relation',
          mode: 'RowExclusiveLock',
          granted: true,
          relation: { ...orders, kind: 'table' },
        },
        {
          processId: '4101',
          lockType: 'transactionid',
          mode: 'ExclusiveLock',
          granted: true,
          relation: null,
        },
        { processId: '4102', lockType: 'transactionid', mode: 'ShareLock', granted: false, relation: null },
      ]
    : [
        {
          processId: '4101',
          lockType: 'RECORD',
          mode: 'X,REC_NOT_GAP',
          granted: true,
          relation: { ...orders, kind: 'table' },
        },
        {
          processId: '4102',
          lockType: 'RECORD',
          mode: 'X,REC_NOT_GAP',
          granted: false,
          relation: { ...orders, kind: 'table' },
        },
      ];
}

const variable = (
  name: string,
  value: string,
  source: string | null = 'default',
  pendingRestart: boolean | null = false,
) => ({ name, value, source, pendingRestart, description: null }) satisfies ServerVariable;

export function fixtureVariables(engine: ServerEngine, kind: 'variables' | 'status'): ServerVariable[] {
  if (engine === 'postgres')
    return kind === 'variables'
      ? [
          variable('max_connections', '100', 'configuration file'),
          variable('shared_buffers', '128MB', 'configuration file', true),
          variable('statement_timeout', '0'),
          variable('work_mem', '4MB'),
        ]
      : [variable('xact_commit', '120394', null, null), variable('blks_hit', '9812234', null, null)];
  return kind === 'variables'
    ? [
        variable('max_connections', '151', 'COMPILED', null),
        variable('innodb_buffer_pool_size', '134217728', 'COMPILED', null),
        variable('sql_mode', 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES', 'GLOBAL', null),
      ]
    : [variable('Threads_connected', '6', null, null), variable('Uptime', '1036800', null, null)];
}

const principal = (fields: Partial<DbPrincipal> & Pick<DbPrincipal, 'name'>): DbPrincipal => ({
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: {},
  memberOf: [],
  passwordExpiresAt: null,
  locked: null,
  ...fields,
});

export function fixturePrincipals(engine: ServerEngine): DbPrincipal[] {
  if (engine === 'postgres')
    return [
      principal({
        name: 'postgres',
        kind: 'role',
        attributes: { superuser: true, createdb: true, createrole: true },
      }),
      principal({ name: 'readers', kind: 'role', canLogin: false }),
      principal({
        name: 'shop_app',
        kind: 'role',
        attributes: { connectionLimit: 20 },
        config: [{ parameter: 'search_path', value: 'shop, public' }],
      }),
      principal({
        name: 'shop_ro',
        kind: 'role',
        memberOf: [{ role: 'readers', admin: false, inherit: true, set: true }],
      }),
    ];
  return [
    principal({
      name: 'root',
      host: 'localhost',
      attributes: { plugin: 'caching_sha2_password' },
      locked: false,
    }),
    principal({ name: 'shop', host: '%', attributes: { plugin: 'caching_sha2_password' }, locked: false }),
    principal({
      name: 'shop_app',
      host: '%',
      attributes: { plugin: 'caching_sha2_password' },
      locked: false,
    }),
    principal({ name: 'shop_ro', host: '%', attributes: { plugin: 'caching_sha2_password' }, locked: false }),
  ];
}

export function fixtureGrants(engine: ServerEngine): PrivilegeGrant[] {
  const table = (name: string) => ({
    kind: 'object' as const,
    ref: {
      connectionId: '',
      database: 'shop',
      schema: engine === 'postgres' ? 'public' : null,
      name,
      kind: 'table' as const,
    },
  });
  // MySQL accounts are user@host: the fixture's are all '%'.
  const host = engine === 'postgres' ? {} : { host: '%' };
  const grant = (principal: string, privilege: string, object: PrivilegeGrant['object']): PrivilegeGrant => ({
    principal: { name: principal, ...host },
    privilege,
    grantable: false,
    grantor: engine === 'postgres' ? 'postgres' : null,
    object,
  });
  return engine === 'postgres'
    ? [
        grant('readers', 'SELECT', table('customers')),
        grant('readers', 'SELECT', table('orders')),
        grant('shop_app', 'USAGE', { kind: 'schema', name: 'public', pattern: null }),
        grant('shop_app', 'INSERT', table('orders')),
      ]
    : [
        grant('shop', 'ALL PRIVILEGES', { kind: 'database', name: 'shop', pattern: null }),
        grant('shop_app', 'SELECT', { kind: 'database', name: 'shop', pattern: null }),
        grant('shop_app', 'INSERT', table('orders')),
        grant('shop_ro', 'SELECT', { kind: 'database', name: null, pattern: 'shop\\_%' }),
      ];
}
