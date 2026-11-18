import { createHash } from 'node:crypto';

import { PASSWORD_MASK, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { stringLiteral } from '../src/dialect/literals';
import type { Flavor } from '../src/flavor';
import { securityMysql, type SecurityContext } from '../src/security/ddl';
import { nativeHash } from '../src/security/native-hash';

// Dialect.security on MySQL and MariaDB (WP 5.11 plan §2.2 and §2.6, Task 3.2). Accounts are `'name'@'host'` string
// literals for the session's sql_mode; databases and tables are backtick-quoted, with a database name's wildcards
// escaped while partial_revokes is off. MariaDB gets the native hash of a mysql_native_password password, never the
// password; MySQL gets the text, which the server rewrites out of its logs.

const ctx = (overrides: Partial<SecurityContext> = {}): SecurityContext => ({
  flavor: 'mysql',
  version: 80406,
  str: (value) => stringLiteral(value, false),
  partialRevokes: false,
  ...overrides,
});
const mariadb = (overrides: Partial<SecurityContext> = {}) =>
  ctx({ flavor: 'mariadb', version: 110803, partialRevokes: null, ...overrides });

const sqlOf = (op: SecurityOperation, context = ctx()) =>
  securityMysql(op, context).statements.map((statement) => statement.sql);
const displayOf = (op: SecurityOperation, context = ctx()) =>
  securityMysql(op, context).statements.map((statement) => statement.display);

const grant = (overrides: Partial<PrivilegeGrant> = {}): PrivilegeGrant => ({
  principal: { name: 'shop_app', host: '%' },
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: { kind: 'database', name: 'shop', pattern: null },
  ...overrides,
});
const table = (name: string, kind: 'table' | 'view' | 'sequence' | 'function' = 'table') => ({
  kind: 'object' as const,
  ref: { connectionId: 'c', database: 'shop', schema: null, name, kind },
});

/** SHA1(SHA1('pencil')) in upper hex, as MariaDB's PASSWORD('pencil') writes it. */
const PENCIL_HASH = '*7614BE58636C810A9D8970A50B3B2A78450413E4';

/** The text a string literal reads as, for the given NO_BACKSLASH_ESCAPES. */
function decode(literal: string, noBackslashEscapes: boolean): string {
  const body = literal.slice(1, -1);
  if (noBackslashEscapes) return body.replace(/''/g, "'");
  const escapes: Record<string, string> = { '0': '\0', n: '\n', r: '\r', Z: '\x1a' };
  return body.replace(/''|\\(.)/g, (match, char: string | undefined) =>
    match === "''" ? "'" : (escapes[char ?? ''] ?? char ?? ''),
  );
}

describe('passwords', () => {
  it('computes the native hash MariaDB stores', () => {
    const expected = `*${createHash('sha1')
      .update(createHash('sha1').update('pencil').digest())
      .digest('hex')
      .toUpperCase()}`;
    expect(nativeHash('pencil')).toBe(expected);
    expect(nativeHash('pencil')).toBe(PENCIL_HASH);
    // The MySQL 5.7 manual's example of PASSWORD('mypass'), the same function.
    expect(nativeHash('mypass')).toBe('*6C8989366EAF75BB670AD8EA7A7FC1176A95CEF4');
  });

  it('MariaDB native passwords are sent hashed', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'shop_app', host: '%', password: 'pencil' };
    expect(sqlOf(op, mariadb())).toEqual([
      `ALTER USER 'shop_app'@'%' IDENTIFIED BY PASSWORD '${PENCIL_HASH}'`,
    ]);
    expect(displayOf(op, mariadb())).toEqual([
      `ALTER USER 'shop_app'@'%' IDENTIFIED BY PASSWORD ${PASSWORD_MASK}`,
    ]);
    const created = securityMysql(
      {
        kind: 'createPrincipal',
        principal: {
          name: 'u',
          host: 'localhost',
          kind: 'user',
          canLogin: true,
          attributes: {},
          password: 'pencil',
        },
      },
      mariadb(),
    );
    expect(created.statements[0]?.sql).toBe(
      `CREATE USER 'u'@'localhost' IDENTIFIED BY PASSWORD '${PENCIL_HASH}'`,
    );
    expect(JSON.stringify(created)).not.toContain('pencil');
  });

  it('other MariaDB plugins and MySQL send text, masked in display', () => {
    const principal = {
      name: 'u',
      host: '%',
      kind: 'user' as const,
      canLogin: true,
      attributes: { plugin: 'ed25519' },
      password: 'pencil',
    };
    const viaPlugin = securityMysql({ kind: 'createPrincipal', principal }, mariadb());
    expect(viaPlugin.statements).toEqual([
      {
        sql: "CREATE USER 'u'@'%' IDENTIFIED VIA ed25519 USING PASSWORD('pencil')",
        display: `CREATE USER 'u'@'%' IDENTIFIED VIA ed25519 USING PASSWORD(${PASSWORD_MASK})`,
      },
    ]);
    expect(viaPlugin.warnings.join(' ')).toMatch(/as text/);
    const mysql = securityMysql(
      {
        kind: 'createPrincipal',
        principal: { ...principal, attributes: { plugin: 'caching_sha2_password' } },
      },
      ctx(),
    );
    expect(mysql.statements).toEqual([
      {
        sql: "CREATE USER 'u'@'%' IDENTIFIED WITH caching_sha2_password BY 'pencil'",
        display: `CREATE USER 'u'@'%' IDENTIFIED WITH caching_sha2_password BY ${PASSWORD_MASK}`,
      },
    ]);
    expect(displayOf({ kind: 'setPassword', name: 'u', password: 'pencil' })).toEqual([
      `ALTER USER 'u'@'%' IDENTIFIED BY ${PASSWORD_MASK}`,
    ]);
  });

  it.each([false, true])(
    'a quote in a password never breaks the statement (NO_BACKSLASH_ESCAPES %s)',
    (noBackslashEscapes) => {
      const password = "a\\' OR '1";
      const [sql] = sqlOf(
        { kind: 'setPassword', name: 'u', host: '%', password },
        ctx({ str: (value) => stringLiteral(value, noBackslashEscapes) }),
      );
      expect(splitStatements(sql ?? '', 'mysql')).toHaveLength(1);
      const literal = /IDENTIFIED BY ('.*')$/.exec(sql ?? '')?.[1] ?? '';
      expect(decode(literal, noBackslashEscapes)).toBe(password);
    },
  );

  it('refuses an empty password, and control characters the redaction wouldn’t find', () => {
    expect(() => sqlOf({ kind: 'setPassword', name: 'u', password: '' })).toThrow(/empty/);
    for (const password of ['a\0b', 'line\nbreak', 'cr\rhere', 'ctrl\x1az'])
      expect(() => sqlOf({ kind: 'setPassword', name: 'u', password })).toThrow(/NUL/);
  });

  it('a new account without a password is created locked, and the preview says so', () => {
    for (const context of [ctx(), mariadb()]) {
      const built = securityMysql(
        {
          kind: 'createPrincipal',
          principal: { name: 'u', host: '%', kind: 'user', canLogin: true, attributes: {} },
        },
        context,
      );
      expect(built.statements.map((statement) => statement.sql)).toEqual([
        "CREATE USER 'u'@'%' ACCOUNT LOCK",
      ]);
      expect(built.warnings.join(' ')).toMatch(/no password, so it is created locked/);
    }
    expect(
      sqlOf({
        kind: 'createPrincipal',
        principal: { name: 'u', kind: 'user', canLogin: true, attributes: {}, password: '' },
      }),
    ).toEqual(["CREATE USER 'u'@'%' ACCOUNT LOCK"]);
  });

  it('a socket account needs no password: it stays unlocked, without the warning, and refuses one', () => {
    for (const [context, using, sql] of [
      [ctx(), 'auth_socket', "CREATE USER 'u'@'localhost' IDENTIFIED WITH auth_socket"],
      [mariadb(), 'unix_socket', "CREATE USER 'u'@'localhost' IDENTIFIED VIA unix_socket"],
    ] as const) {
      const principal = {
        name: 'u',
        host: 'localhost',
        kind: 'user' as const,
        canLogin: true,
        attributes: { plugin: using },
      };
      const built = securityMysql({ kind: 'createPrincipal', principal }, context);
      expect(built.statements.map((statement) => statement.sql)).toEqual([sql]);
      expect(built.warnings.join(' ')).not.toMatch(/no password/);
      expect(() =>
        securityMysql({ kind: 'createPrincipal', principal: { ...principal, password: 'pencil' } }, context),
      ).toThrow(/takes no password/);
    }
  });

  it('refuses a plugin the server doesn’t offer', () => {
    expect(() =>
      securityMysql(
        {
          kind: 'createPrincipal',
          principal: { name: 'u', kind: 'user', canLogin: true, attributes: { plugin: 'x; DROP' } },
        },
        ctx(),
      ),
    ).toThrow(/plugin/);
  });
});

describe('accounts', () => {
  it('are quoted as literals', () => {
    expect(sqlOf({ kind: 'dropPrincipal', name: "x'", host: "%'" })).toEqual(["DROP USER 'x'''@'%'''"]);
    expect(sqlOf({ kind: 'dropPrincipal', name: '"; DROP USER root; --' })).toEqual([
      `DROP USER '"; DROP USER root; --'@'%'`,
    ]);
  });

  it('refuses a NUL, and names longer than the server allows', () => {
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'a\0b' })).toThrow(/NUL/);
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'x'.repeat(33) })).toThrow(/32/);
    expect(sqlOf({ kind: 'dropPrincipal', name: 'x'.repeat(33), host: '%' }, mariadb())).toHaveLength(1);
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'x'.repeat(81), host: '%' }, mariadb())).toThrow(/80/);
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'x', host: 'h'.repeat(256) })).toThrow(/255/);
  });

  it('creates a user with limits, a lock and a password lifetime', () => {
    expect(
      sqlOf({
        kind: 'createPrincipal',
        principal: {
          name: 'u',
          host: 'localhost',
          kind: 'user',
          canLogin: false,
          attributes: { maxQueriesPerHour: 100, maxUserConnections: 5, expiresAfterDays: 90 },
        },
      }),
    ).toEqual([
      "CREATE USER 'u'@'localhost' WITH MAX_QUERIES_PER_HOUR 100 MAX_USER_CONNECTIONS 5 ACCOUNT LOCK " +
        'PASSWORD EXPIRE INTERVAL 90 DAY',
    ]);
  });

  it('alters, renames and drops', () => {
    expect(
      sqlOf({
        kind: 'alterPrincipal',
        name: 'u',
        host: '%',
        patch: { name: 'v', host: 'localhost', canLogin: true, attributes: { expiresAfterDays: 0 } },
      }),
    ).toEqual([
      "RENAME USER 'u'@'%' TO 'v'@'localhost'",
      "ALTER USER 'v'@'localhost' ACCOUNT UNLOCK PASSWORD EXPIRE NEVER",
    ]);
    expect(
      sqlOf({ kind: 'alterPrincipal', name: 'u', patch: { attributes: { expiresAfterDays: null } } }),
    ).toEqual(["ALTER USER 'u'@'%' PASSWORD EXPIRE DEFAULT"]);
    expect(() =>
      sqlOf({
        kind: 'alterPrincipal',
        name: 'u',
        patch: { attributes: { plugin: 'mysql_native_password' } },
      }),
    ).toThrow(/plugin/);
    expect(() =>
      sqlOf({ kind: 'alterPrincipal', name: 'u', patch: { attributes: { maxUserConnections: -1 } } }),
    ).toThrow();
  });

  it('MariaDB roles have no host', () => {
    const role = securityMysql(
      {
        kind: 'createPrincipal',
        principal: { name: 'readers', host: '%', kind: 'role', canLogin: false, attributes: {} },
      },
      mariadb(),
    );
    expect(role.statements.map((statement) => statement.sql)).toEqual(["CREATE ROLE 'readers'"]);
    expect(role.warnings.join(' ')).toMatch(/no host/);
    expect(sqlOf({ kind: 'dropPrincipal', name: 'readers' }, mariadb())).toEqual(["DROP ROLE 'readers'"]);
    expect(sqlOf({ kind: 'dropPrincipal', name: 'u', host: '%' }, mariadb())).toEqual(["DROP USER 'u'@'%'"]);
    // A MySQL role is an account: user@host.
    expect(
      sqlOf({
        kind: 'createPrincipal',
        principal: { name: 'readers', kind: 'role', canLogin: false, attributes: {} },
      }),
    ).toEqual(["CREATE ROLE 'readers'@'%'"]);
  });

  it('setConfig, reassignTo and dropOwned are refused', () => {
    expect(() => sqlOf({ kind: 'setConfig', name: 'u', parameter: 'x', value: '1' })).toThrow();
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'u', reassignTo: 'v' })).toThrow();
    expect(() => sqlOf({ kind: 'dropPrincipal', name: 'u', dropOwned: true })).toThrow();
  });
});

describe('grants', () => {
  it('group privileges that share account, target and grant option', () => {
    expect(
      sqlOf({
        kind: 'grant',
        grants: [
          grant(),
          grant({ privilege: 'INSERT' }),
          grant({ privilege: 'UPDATE', grantable: true }),
          grant({ object: { kind: 'global', name: null, pattern: null }, privilege: 'PROCESS' }),
          grant({ object: table('orders') }),
          grant({ object: table('recent_orders', 'view'), privilege: 'SHOW VIEW' }),
        ],
      }),
    ).toEqual([
      "GRANT SELECT, INSERT ON `shop`.* TO 'shop_app'@'%'",
      "GRANT UPDATE ON `shop`.* TO 'shop_app'@'%' WITH GRANT OPTION",
      "GRANT PROCESS ON *.* TO 'shop_app'@'%'",
      "GRANT SELECT ON `shop`.`orders` TO 'shop_app'@'%'",
      "GRANT SHOW VIEW ON `shop`.`recent_orders` TO 'shop_app'@'%'",
    ]);
  });

  it('database names escape wildcards while partial_revokes is off', () => {
    const op: SecurityOperation = {
      kind: 'grant',
      grants: [grant({ object: { kind: 'database', name: 'shop_db', pattern: null } })],
    };
    expect(sqlOf(op)).toEqual(["GRANT SELECT ON `shop\\_db`.* TO 'shop_app'@'%'"]);
    expect(sqlOf(op, mariadb())).toEqual(["GRANT SELECT ON `shop\\_db`.* TO 'shop_app'@'%'"]);
    expect(sqlOf(op, ctx({ partialRevokes: true }))).toEqual([
      "GRANT SELECT ON `shop_db`.* TO 'shop_app'@'%'",
    ]);
    // A schema is a database here.
    expect(
      sqlOf({ kind: 'grant', grants: [grant({ object: { kind: 'schema', name: 'a%b', pattern: null } })] }),
    ).toEqual(["GRANT SELECT ON `a\\%b`.* TO 'shop_app'@'%'"]);
  });

  it('database names escape the escape character too', () => {
    const on = (name: string) =>
      sqlOf({ kind: 'grant', grants: [grant({ object: { kind: 'database', name, pattern: null } })] });
    expect(on('a\\_b')).toEqual(["GRANT SELECT ON `a\\\\\\_b`.* TO 'shop_app'@'%'"]);
    expect(on('a\\b')).toEqual(["GRANT SELECT ON `a\\\\b`.* TO 'shop_app'@'%'"]);
  });

  it('a backtick in a database or table name is doubled', () => {
    expect(
      sqlOf({
        kind: 'grant',
        grants: [
          grant({ object: { kind: 'database', name: 'we`ird', pattern: null } }),
          grant({
            object: {
              kind: 'object',
              ref: { connectionId: 'c', database: 'sh`op', schema: null, name: 'or`ders', kind: 'table' },
            },
          }),
        ],
      }),
    ).toEqual([
      "GRANT SELECT ON `we``ird`.* TO 'shop_app'@'%'",
      "GRANT SELECT ON `sh``op`.`or``ders` TO 'shop_app'@'%'",
    ]);
  });

  it('MariaDB grants warn that they create a missing account, unless NO_AUTO_CREATE_USER is on', () => {
    const op: SecurityOperation = { kind: 'grant', grants: [grant()] };
    expect(securityMysql(op, mariadb()).warnings.join(' ')).toMatch(/NO_AUTO_CREATE_USER/);
    expect(securityMysql(op, mariadb({ noAutoCreateUser: true })).warnings).toEqual([]);
    expect(securityMysql(op, ctx()).warnings).toEqual([]);
  });

  it('patterns keep their wildcards, and are refused while partial_revokes is on', () => {
    const op: SecurityOperation = {
      kind: 'grant',
      grants: [grant({ object: { kind: 'database', name: null, pattern: 'shop\\_%' } })],
    };
    expect(sqlOf(op)).toEqual(["GRANT SELECT ON `shop\\_%`.* TO 'shop_app'@'%'"]);
    expect(() => sqlOf(op, ctx({ partialRevokes: true }))).toThrow(/partial_revokes/);
    expect(() =>
      sqlOf({ kind: 'grant', grants: [grant({ object: { kind: 'database', name: null, pattern: '*' } })] }),
    ).toThrow();
  });

  it('only the listed privileges are written', () => {
    expect(() => sqlOf({ kind: 'grant', grants: [grant({ privilege: 'SELECT FROM' })] })).toThrow();
    expect(() => sqlOf({ kind: 'grant', grants: [grant({ privilege: 'PROCESS' })] })).toThrow(/PROCESS/);
    expect(() => sqlOf({ kind: 'grant', grants: [grant({ object: table('f', 'function') })] })).toThrow();
  });

  it('the grant option alone can be revoked', () => {
    expect(
      sqlOf({
        kind: 'revoke',
        grants: [
          grant(),
          grant({ privilege: 'INSERT', grantable: true }),
          grant({ privilege: 'UPDATE', grantable: true }),
        ],
      }),
    ).toEqual([
      "REVOKE SELECT ON `shop`.* FROM 'shop_app'@'%'",
      "REVOKE GRANT OPTION ON `shop`.* FROM 'shop_app'@'%'",
    ]);
    expect(
      securityMysql({ kind: 'revoke', grants: [grant({ grantable: true })] }, ctx()).warnings.join(' '),
    ).toMatch(/every privilege the account holds at that level/);
  });
});

describe('roles', () => {
  it('granting a role warns that it is inactive until a default role', () => {
    const built = securityMysql(
      {
        kind: 'grantRole',
        role: { name: 'readers' },
        member: { name: 'shop_app', host: '%' },
        admin: true,
      },
      ctx(),
    );
    expect(built.statements.map((statement) => statement.sql)).toEqual([
      "GRANT 'readers'@'%' TO 'shop_app'@'%' WITH ADMIN OPTION",
    ]);
    expect(built.warnings.join(' ')).toMatch(/SET DEFAULT ROLE/);
    expect(
      sqlOf({ kind: 'grantRole', role: { name: 'readers' }, member: { name: 'r2' } }, mariadb()),
    ).toEqual(["GRANT 'readers' TO 'r2'"]);
  });

  it('inherit and set are refused', () => {
    for (const flavor of ['mysql', 'mariadb'] as Flavor[]) {
      const context = flavor === 'mysql' ? ctx() : mariadb();
      expect(() =>
        sqlOf(
          { kind: 'grantRole', role: { name: 'r' }, member: { name: 'u', host: '%' }, inherit: true },
          context,
        ),
      ).toThrow();
      expect(() =>
        sqlOf(
          { kind: 'revokeRole', role: { name: 'r' }, member: { name: 'u', host: '%' }, set: true },
          context,
        ),
      ).toThrow();
    }
  });

  it('revokes a role, and on MariaDB its ADMIN option alone', () => {
    expect(sqlOf({ kind: 'revokeRole', role: { name: 'r' }, member: { name: 'u', host: '%' } })).toEqual([
      "REVOKE 'r'@'%' FROM 'u'@'%'",
    ]);
    expect(
      sqlOf(
        { kind: 'revokeRole', role: { name: 'r' }, member: { name: 'u', host: '%' }, admin: true },
        mariadb(),
      ),
    ).toEqual(["REVOKE ADMIN OPTION FOR 'r' FROM 'u'@'%'"]);
    expect(() =>
      sqlOf({ kind: 'revokeRole', role: { name: 'r' }, member: { name: 'u', host: '%' }, admin: true }),
    ).toThrow(/ADMIN/);
  });
});
