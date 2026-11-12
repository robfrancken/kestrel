import {
  DbPrincipalSchema,
  PrivilegeGrantSchema,
  SecurityCapabilitiesSchema,
  suiteError,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mariadbInfo, mysqlDescriptor, mysqlInfo } from '../src/descriptor';
import type { TextRow } from '../src/introspect/catalog';
import { securityCapabilitiesMysql } from '../src/security/capabilities';
import {
  currentAccount,
  listPrincipals,
  principalsSql,
  toDbPrincipal,
  type AccountRow,
  type RoleEdge,
} from '../src/security/principals';
import {
  listPrivileges,
  parseGrantee,
  patternMatches,
  privilegesSql,
  toPrivilegeGrant,
  type GrantRow,
} from '../src/security/privileges';

// Accounts and privileges on MySQL and MariaDB (WP 5.11 plan §2.2, Task 3.1): mysql.user (never
// authentication_string or Password), mysql.role_edges or mysql.roles_mapping, and the information_schema privilege
// views. An account that can't read mysql.user sees only itself, and the list says why.

const account = (overrides: Partial<AccountRow> = {}): AccountRow => ({
  user: 'shop_app',
  host: '%',
  plugin: 'caching_sha2_password',
  locked: false,
  expired: false,
  lifetime: null,
  lastChanged: null,
  maxQuestions: 0,
  maxUpdates: 0,
  maxConnections: 0,
  maxUserConnections: 0,
  noPassword: false,
  defaultLifetime: 0,
  isRole: null,
  ...overrides,
});

const edge = (overrides: Partial<RoleEdge> = {}): RoleEdge => ({
  role: 'readers',
  roleHost: '%',
  member: 'shop_app',
  memberHost: '%',
  admin: false,
  ...overrides,
});

const grantRow = (overrides: Partial<GrantRow> = {}): GrantRow => ({
  level: 'object',
  database: 'shop',
  name: 'orders',
  tableType: 'BASE TABLE',
  grantee: "'shop_app'@'%'",
  privilege: 'SELECT',
  grantable: false,
  ...overrides,
});

/** A catalog that answers each statement with `answer(sql)` (or throws what it returns) and records what it was sent. */
function fakeRun(answer: (sql: string) => TextRow[] | Error = () => []) {
  const sent: string[] = [];
  const run = (sql: string): Promise<TextRow[]> => {
    sent.push(sql);
    const rows = answer(sql);
    return rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows);
  };
  return { run, sent };
}

const denied = () =>
  suiteError('QUERY_ERROR', "SELECT command denied to user 'shop_app'@'%' for table 'user'", {
    engineCode: '1142',
  });

const DAY = 86_400;

describe('toDbPrincipal', () => {
  it('maps an account, and never a password', () => {
    const principal = toDbPrincipal(
      account({ maxQuestions: 100, maxUserConnections: 5, lifetime: 90 }),
      [],
      'mysql',
    );
    expect(DbPrincipalSchema.parse(principal)).toEqual(principal);
    expect(principal).toEqual({
      name: 'shop_app',
      host: '%',
      kind: 'user',
      canLogin: true,
      locked: false,
      passwordExpiresAt: null,
      memberOf: [],
      attributes: {
        plugin: 'caching_sha2_password',
        maxQueriesPerHour: 100,
        maxUpdatesPerHour: 0,
        maxConnectionsPerHour: 0,
        maxUserConnections: 5,
        expiresAfterDays: 90,
        builtIn: false,
      },
    });
    expect(Object.keys(principal.attributes).filter((key) => /pass|hash|verifier/i.test(key))).toEqual([]);
  });

  it('calls a locked account unable to log in', () => {
    expect(toDbPrincipal(account({ locked: true }), [], 'mysql')).toMatchObject({
      kind: 'user',
      canLogin: false,
      locked: true,
    });
  });

  it('on MySQL, a role is a FROM side of role_edges, or a locked account with no password', () => {
    expect(toDbPrincipal(account({ user: 'readers' }), [edge()], 'mysql')).toMatchObject({
      kind: 'role',
      canLogin: false,
    });
    expect(
      toDbPrincipal(account({ user: 'writers', locked: true, noPassword: true }), [], 'mysql'),
    ).toMatchObject({ kind: 'role', canLogin: false, host: '%' });
    expect(toDbPrincipal(account({ locked: true }), [], 'mysql').kind).toBe('user');
  });

  it('on MariaDB, a role is is_role, with no host', () => {
    expect(toDbPrincipal(account({ user: 'readers', host: '', isRole: true }), [], 'mariadb')).toMatchObject({
      kind: 'role',
      host: null,
      canLogin: false,
    });
    expect(toDbPrincipal(account({ isRole: false }), [], 'mariadb').kind).toBe('user');
  });

  it('lists the roles an account belongs to, with ADMIN', () => {
    const edges = [
      edge(),
      edge({ role: 'writers', admin: true }),
      edge({ role: 'others', member: 'shop_app', memberHost: 'localhost' }),
    ];
    expect(toDbPrincipal(account(), edges, 'mysql').memberOf).toEqual([
      { role: 'readers', admin: false, inherit: null, set: null },
      { role: 'writers', admin: true, inherit: null, set: null },
    ]);
    // A MariaDB role's own memberships have an empty member host.
    expect(
      toDbPrincipal(
        account({ user: 'r', host: '', isRole: true }),
        [edge({ member: 'r', memberHost: '' })],
        'mariadb',
      ).memberOf,
    ).toEqual([{ role: 'readers', admin: false, inherit: null, set: null }]);
  });

  it('works out when a password expires, from the lifetime and the last change', () => {
    const changed = Date.UTC(2026, 0, 1) / 1000;
    const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
    expect(
      toDbPrincipal(account({ lastChanged: changed, lifetime: 30 }), [], 'mysql').passwordExpiresAt,
    ).toBe(iso(changed + 30 * DAY));
    // No lifetime of its own: the server's default_password_lifetime.
    expect(
      toDbPrincipal(account({ lastChanged: changed, defaultLifetime: 10 }), [], 'mysql').passwordExpiresAt,
    ).toBe(iso(changed + 10 * DAY));
    // 0 is never.
    expect(
      toDbPrincipal(account({ lastChanged: changed, lifetime: 0, defaultLifetime: 10 }), [], 'mysql')
        .passwordExpiresAt,
    ).toBeNull();
    // Expired: when it was last changed.
    expect(
      toDbPrincipal(account({ lastChanged: changed, expired: true }), [], 'mysql').passwordExpiresAt,
    ).toBe(iso(changed));
  });

  it('marks the accounts the server made for itself', () => {
    for (const user of ['mysql.sys', 'mysql.session', 'mysql.infoschema', 'mariadb.sys'])
      expect(toDbPrincipal(account({ user, host: 'localhost' }), [], 'mysql').attributes.builtIn).toBe(true);
    expect(toDbPrincipal(account({ user: 'root', host: 'localhost' }), [], 'mysql').attributes.builtIn).toBe(
      false,
    );
  });
});

describe('principals SQL', () => {
  it('never reads a password column', () => {
    const mysql = principalsSql('mysql');
    expect(mysql).toContain('mysql.user');
    expect(mysql.replace("authentication_string = ''", '')).not.toMatch(/authentication_string|\bPassword\b/);
    // MariaDB 10.4+: mysql.user is a view without the lock and lifetime columns; the accounts are global_priv's JSON.
    const mariadb = principalsSql('mariadb');
    expect(mariadb).toContain('FROM mysql.global_priv');
    expect(
      mariadb.replace("COALESCE(JSON_VALUE(g.Priv, '$.authentication_string'), '') = ''", ''),
    ).not.toMatch(/authentication_string|\bPassword\b/);
    // Priv is only ever read one named field at a time.
    expect(mariadb.replace(/JSON_VALUE\(g\.Priv, '\$\.\w+'\)/g, '')).not.toContain('Priv');
  });

  it('reads is_role on MariaDB only', () => {
    expect(principalsSql('mariadb')).toContain('is_role');
    expect(principalsSql('mysql')).not.toContain('is_role');
  });
});

describe('listPrincipals and currentAccount', () => {
  const userCells: TextRow = [
    'shop_app',
    '%',
    'caching_sha2_password',
    'N',
    'N',
    null,
    '1767225600',
    '0',
    '0',
    '0',
    '3',
    '0',
    '0',
    null,
  ];

  it('reads the accounts and their roles', async () => {
    const { run, sent } = fakeRun((sql) =>
      sql.includes('role_edges') ? [['readers', '%', 'shop_app', '%', 'Y']] : [userCells],
    );
    const [principal] = await listPrincipals(run, 'mysql');
    expect(sent).toHaveLength(2);
    expect(principal).toMatchObject({
      name: 'shop_app',
      host: '%',
      kind: 'user',
      attributes: { maxUserConnections: 3 },
      memberOf: [{ role: 'readers', admin: true, inherit: null, set: null }],
    });
  });

  it('reads MariaDB’s answer from global_priv: a role, and a locked account whose password has expired', async () => {
    // The cells MariaDB 11.8 gives principalsSql('mariadb'): JSON_VALUE text, comparisons as 1 or 0, NULL for a key the
    // document doesn't have (a role has no plugin or limits). Built from the global_priv keys, as Docker is down here.
    const { run } = fakeRun((sql) =>
      sql.includes('roles_mapping')
        ? [['readers', '', 'shop_app', '%', 'N']]
        : [
            ['readers', '', null, '0', '0', null, null, null, null, null, null, '1', '0', '1'],
            [
              'shop_app',
              '%',
              'mysql_native_password',
              '1',
              '1',
              null,
              '0',
              '0',
              '0',
              '0',
              '5',
              '0',
              '180',
              '0',
            ],
          ],
    );
    const [role, user] = await listPrincipals(run, 'mariadb');
    expect(role).toMatchObject({
      name: 'readers',
      host: null,
      kind: 'role',
      canLogin: false,
      passwordExpiresAt: null,
    });
    expect(user).toMatchObject({
      name: 'shop_app',
      host: '%',
      kind: 'user',
      canLogin: false,
      locked: true,
      // password_last_changed 0: expired.
      passwordExpiresAt: new Date(0).toISOString(),
      attributes: { plugin: 'mysql_native_password', maxUserConnections: 5, expiresAfterDays: null },
      memberOf: [{ role: 'readers', admin: false, inherit: null, set: null }],
    });
    for (const principal of [role, user]) DbPrincipalSchema.parse(principal);
  });

  it('reads roles_mapping on MariaDB', async () => {
    const { run, sent } = fakeRun(() => []);
    await listPrincipals(run, 'mariadb');
    expect(sent.some((sql) => sql.includes('mysql.roles_mapping'))).toBe(true);
  });

  it('without mysql.user, lists only the current account', async () => {
    const { run } = fakeRun((sql) => (sql.includes('mysql.user') ? denied() : [['shop_app@%']]));
    expect(await listPrincipals(run, 'mysql')).toEqual([
      {
        name: 'shop_app',
        host: '%',
        kind: 'user',
        canLogin: true,
        attributes: {},
        memberOf: [],
        passwordExpiresAt: null,
        locked: null,
      },
    ]);
  });

  it('passes any other failure on', async () => {
    const { run } = fakeRun(() => suiteError('QUERY_ERROR', 'gone', { engineCode: '2013' }));
    await expect(listPrincipals(run, 'mysql')).rejects.toMatchObject({ message: 'gone' });
  });

  it('splits CURRENT_USER() at its last @, and says what limits the list', async () => {
    const full = fakeRun((sql) => (sql.includes('CURRENT_USER') ? [['a@b@localhost']] : []));
    expect(await currentAccount(full.run, 'mysql')).toEqual({
      principal: { name: 'a@b', host: 'localhost' },
      limitedBy: null,
    });
    const limited = fakeRun((sql) => (sql.includes('CURRENT_USER') ? [['shop_app@%']] : denied()));
    expect(await currentAccount(limited.run, 'mysql')).toEqual({
      principal: { name: 'shop_app', host: '%' },
      limitedBy: 'SELECT on mysql.user',
    });
    // MariaDB's probe reads the table its list reads.
    expect(await currentAccount(limited.run, 'mariadb')).toMatchObject({
      limitedBy: 'SELECT on mysql.global_priv',
    });
    expect(limited.sent.at(-1)).toBe('SELECT 1 FROM mysql.global_priv LIMIT 0');
  });
});

describe('parseGrantee', () => {
  it.each([
    ["'shop_app'@'%'", { name: 'shop_app', host: '%' }],
    ["'a@b'@'%'", { name: 'a@b', host: '%' }],
    ["'bob'@'10.0.0.%'", { name: 'bob', host: '10.0.0.%' }],
    ["'readers'", { name: 'readers' }],
    ["'readers'@''", { name: 'readers' }],
  ])('reads %s', (grantee, ref) => {
    expect(parseGrantee(grantee)).toEqual(ref);
  });
});

describe('toPrivilegeGrant', () => {
  it('maps a global grant', () => {
    const grant = toPrivilegeGrant(grantRow({ level: 'global', database: null, name: null }), false);
    expect(PrivilegeGrantSchema.parse(grant)).toEqual(grant);
    expect(grant).toEqual({
      principal: { name: 'shop_app', host: '%' },
      privilege: 'SELECT',
      grantable: false,
      grantor: null,
      object: { kind: 'global', name: null, pattern: null },
    });
  });

  it('a database name with an unescaped wildcard is a pattern', () => {
    const at = (database: string, partialRevokes: boolean) =>
      toPrivilegeGrant(grantRow({ level: 'database', database, name: null }), partialRevokes).object;
    expect(at('shop\\_%', false)).toEqual({ kind: 'database', name: null, pattern: 'shop\\_%' });
    expect(at('shop_db', false)).toEqual({ kind: 'database', name: null, pattern: 'shop_db' });
    expect(at('shop\\_db', false)).toEqual({ kind: 'database', name: 'shop_db', pattern: null });
    // With partial_revokes on, the wildcards are literal.
    expect(at('shop_db', true)).toEqual({ kind: 'database', name: 'shop_db', pattern: null });
  });

  it('maps tables, views and MariaDB sequences', () => {
    const kind = (tableType: string | null) => {
      const { object } = toPrivilegeGrant(grantRow({ tableType }), false);
      return object.kind === 'object' ? object.ref.kind : null;
    };
    expect(kind('BASE TABLE')).toBe('table');
    expect(kind('VIEW')).toBe('view');
    expect(kind('SEQUENCE')).toBe('sequence');
    // A grant on a table that doesn't exist (MySQL allows one).
    expect(kind(null)).toBe('table');
    expect(toPrivilegeGrant(grantRow({ grantable: true }), false).object).toEqual({
      kind: 'object',
      ref: { connectionId: '', database: 'shop', schema: null, name: 'orders', kind: 'table' },
    });
  });
});

describe('listPrivileges', () => {
  const cells = (row: GrantRow): TextRow => [
    row.level,
    row.database,
    row.name,
    row.tableType,
    row.grantee,
    row.privilege,
    row.grantable ? 'YES' : 'NO',
  ];

  it('scopes a database to its own grants, the global ones and the patterns that apply', async () => {
    const { run, sent } = fakeRun(() =>
      [
        grantRow({ level: 'global', database: null, name: null, privilege: 'PROCESS' }),
        grantRow({ level: 'database', database: 'shop', name: null }),
        grantRow({ level: 'database', database: 'other', name: null }),
        grantRow({ level: 'database', database: 'sh%', name: null }),
        grantRow({ level: 'database', database: 'other\\_%', name: null }),
        grantRow(),
      ].map(cells),
    );
    const grants = await listPrivileges(run, 'mysql', false, {
      object: { connectionId: 'c', database: null, schema: null, name: 'shop', kind: 'database' },
    });
    expect(grants.map((grant) => grant.object)).toEqual([
      { kind: 'global', name: null, pattern: null },
      { kind: 'database', name: 'shop', pattern: null },
      { kind: 'database', name: null, pattern: 'sh%' },
      {
        kind: 'object',
        ref: { connectionId: '', database: 'shop', schema: null, name: 'orders', kind: 'table' },
      },
    ]);
    expect(sent[0]).toContain('USER_PRIVILEGES');
  });

  it('scopes an account to its own grants, by name and host', async () => {
    const { run } = fakeRun(() =>
      [
        grantRow(),
        grantRow({ grantee: "'Shop_App'@'%'" }),
        grantRow({ grantee: "'shop_app'@'localhost'" }),
      ].map(cells),
    );
    const grants = await listPrivileges(run, 'mysql', false, { principal: { name: 'shop_app', host: '%' } });
    expect(grants.map((grant) => grant.principal)).toEqual([{ name: 'shop_app', host: '%' }]);
  });

  it('drops a privilege the contract can’t carry', async () => {
    const { run } = fakeRun(() => [cells(grantRow({ privilege: 'select' }))]);
    expect(await listPrivileges(run, 'mysql', false, {})).toEqual([]);
  });
});

describe('patternMatches', () => {
  it.each([
    ['sh%', 'shop', true],
    ['shop\\_%', 'shop_eu', true],
    ['shop\\_%', 'shopXeu', false],
    ['shop_db', 'shopXdb', true],
    ['shop\\_db', 'shopXdb', false],
    ['a.b%', 'aXbc', false],
    ['other\\_%', 'shop', false],
    ['%', '', true],
    ['%%', 'x', true],
    ['_', '', false],
    ['%op', 'shop', true],
    ['s%p%', 'shop_eu', true],
    ['s%x', 'shop', false],
    ['a\\\\b', 'a\\b', true],
    ['a\\%', 'a%', true],
    ['a\\%', 'ab', false],
    ['é_', 'éa', true],
  ])('%s against %s: %s', (pattern, database, expected) => {
    expect(patternMatches(pattern, database)).toBe(expected);
  });

  it('stays fast on a pattern built to backtrack, as a server could send one', () => {
    const pattern = `${'%a'.repeat(40)}b`;
    const started = performance.now();
    expect(patternMatches(pattern, 'a'.repeat(20_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('privileges SQL', () => {
  it('leaves out USAGE, which means no privileges', () => {
    expect(privilegesSql({}, 'mysql')).toMatch(/PRIVILEGE_TYPE <> 'USAGE'/);
  });

  it('binds names as hex literals, and reads one object only for an object scope', () => {
    const sql = privilegesSql(
      { object: { connectionId: 'c', database: 'shop', schema: null, name: 'orders', kind: 'table' } },
      'mysql',
    );
    expect(sql).not.toContain('orders');
    expect(sql).toContain(`X'${Buffer.from('orders').toString('hex')}'`);
    expect(sql).not.toMatch(/USER_PRIVILEGES|SCHEMA_PRIVILEGES/);
  });

  it('asks for a MariaDB role by its name alone', () => {
    const sql = privilegesSql({ principal: { name: 'readers' } }, 'mariadb');
    expect(sql).toContain(`X'${Buffer.from("'readers'").toString('hex')}'`);
    expect(privilegesSql({ principal: { name: 'readers' } }, 'mysql')).toContain(
      `X'${Buffer.from("'readers'@'%'").toString('hex')}'`,
    );
  });
});

describe('the security descriptor', () => {
  it('parses, and follows the version', () => {
    for (const [flavor, version] of [
      ['mysql', 80043],
      ['mysql', 80406],
      ['mysql', 90400],
      ['mariadb', 101114],
      ['mariadb', 110803],
      ['mysql', null],
    ] as const)
      expect(SecurityCapabilitiesSchema.safeParse(securityCapabilitiesMysql(flavor, version)).success).toBe(
        true,
      );
    const plugins = (flavor: 'mysql' | 'mariadb', version: number) =>
      securityCapabilitiesMysql(flavor, version).attributes.find((spec) => spec.key === 'plugin')?.choices;
    expect(plugins('mysql', 80043)).toContain('mysql_native_password');
    expect(plugins('mysql', 80406)).toEqual(['caching_sha2_password', 'auth_socket']);
    expect(plugins('mariadb', 110803)).toEqual(['mysql_native_password', 'ed25519', 'unix_socket']);
  });

  it('has no attribute key a password scan would flag', () => {
    for (const flavor of ['mysql', 'mariadb'] as const)
      expect(
        securityCapabilitiesMysql(flavor, null).attributes.filter((spec) =>
          /pass|hash|verifier/i.test(spec.key),
        ),
      ).toEqual([]);
  });

  it('is declared with the users features, by the descriptors and for each server', () => {
    for (const info of [mysqlInfo, mariadbInfo]) {
      expect(info.capabilities.features).toEqual(
        expect.arrayContaining(['principals', 'privileges', 'securityDdl']),
      );
      expect(info.capabilities.security?.hosts).toBe(true);
    }
    const server = { version: '', versionNumber: 80406, flavor: 'mysql' };
    expect(mysqlDescriptor.capabilitiesFor(server).security).toEqual(
      securityCapabilitiesMysql('mysql', 80406),
    );
    for (const descriptor of [mysqlDescriptor, mariadbDescriptor]) {
      expect(typeof descriptor.principals).toBe('function');
      expect(typeof descriptor.currentAccount).toBe('function');
      expect(typeof descriptor.privileges).toBe('function');
      expect(typeof descriptor.createDialect(null).security).toBe('function');
    }
  });
});
