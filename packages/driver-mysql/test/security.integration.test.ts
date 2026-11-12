import { randomBytes } from 'node:crypto';

import {
  DbPrincipalSchema,
  PrivilegeGrantSchema,
  type PrivilegeGrant,
  type SecurityOperation,
} from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { mysqlDescriptor } from '../src/descriptor';
import { currentAccountMysql, principalsMysql, privilegesMysql } from '../src/security';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// Accounts and privileges against the published servers (WP 5.11 plan, Tasks 3.1 and 3.2; needs pnpm test:env:up, so
// it runs in the daily dev run). Changes go through the dialect's statements, as the core runs them after the gate.
// The listings are compared with SHOW GRANTS (USR-3); an account the dialect created signs in with its password; a
// grant on `shop_db` doesn't reach `shopXdb`; an account that can't read mysql.user sees only itself; MySQL keeps the
// password out of performance_schema's statement history (USR-2). The conformance `principals` group covers the rest.

describe.each(SERVERS)('accounts and privileges on $label', (server: TestServer) => {
  const suffix = randomBytes(4).toString('hex');
  // Accounts are server-wide, so their names are unique to the run (04 §2.4). MySQL allows 32 characters.
  const app = `sec_app_${suffix}`;
  const readers = `sec_rd_${suffix}`;
  const plain = `sec_pl_${suffix}`;
  const database = `sec_${suffix}_db`;
  const lookalike = `sec_${suffix}Xdb`;
  const password = `Pencil'\\-${suffix}`;
  const mariadb = server.flavor === 'mariadb';
  const sessions: MysqlSession[] = [];
  let admin: MysqlSession;

  const open = async (overrides: Parameters<typeof params>[1] = {}): Promise<MysqlSession> => {
    const session = await connectMysql(
      params(server, overrides),
      new AbortController().signal,
      server.flavor,
    );
    sessions.push(session);
    return session;
  };
  /** Runs an operation's statements on `on`, with that session's own dialect, as the core does after the gate. */
  async function apply(op: SecurityOperation, on: MysqlSession = admin): Promise<void> {
    const built = mysqlDescriptor.createDialect(on.server).security?.(op);
    if (!built) throw new Error('The MySQL dialect has no security DDL');
    for (const statement of built.statements) await on.query(statement.sql);
  }
  const user = (name: string) => ({ name, host: '%' });
  const grant = (patch: Partial<PrivilegeGrant>): PrivilegeGrant => ({
    principal: user(app),
    privilege: 'SELECT',
    grantable: false,
    grantor: null,
    object: { kind: 'database', name: database, pattern: null },
    ...patch,
  });
  const showGrants = async (name: string): Promise<string> =>
    (await admin.query(`SHOW GRANTS FOR '${name}'@'%'`))
      .map((row) => (typeof row[0] === 'string' ? row[0] : ''))
      .join('\n');

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE DATABASE \`${lookalike}\``,
      `CREATE TABLE \`${database}\`.orders (id INT PRIMARY KEY)`,
      `CREATE TABLE \`${lookalike}\`.orders (id INT PRIMARY KEY)`,
    ]);
    admin = await open();
  }, 60_000);

  afterAll(async () => {
    for (const session of sessions) await session.close().catch(() => undefined);
    await asRoot(server, [
      `DROP USER IF EXISTS '${app}'@'%', '${plain}'@'%'`,
      mariadb ? `DROP ROLE IF EXISTS '${readers}'` : `DROP ROLE IF EXISTS '${readers}'@'%'`,
      `DROP DATABASE IF EXISTS \`${database}\``,
      `DROP DATABASE IF EXISTS \`${lookalike}\``,
    ]).catch(() => undefined);
  });

  it('creates a locked account with limits, a member of a role with ADMIN, and lists it (and MySQL keeps the password out of performance_schema)', async () => {
    await apply({
      kind: 'createPrincipal',
      principal: { name: readers, kind: 'role', canLogin: false, attributes: {} },
    });
    await apply({
      kind: 'createPrincipal',
      principal: {
        name: app,
        host: '%',
        kind: 'user',
        canLogin: false,
        attributes: { maxQueriesPerHour: 100, maxUserConnections: 3, expiresAfterDays: 30 },
        password,
      },
    });
    if (!mariadb) {
      // Straight after the statement, before the thread's short history moves on.
      const history = await admin.query(
        `SELECT SQL_TEXT FROM performance_schema.events_statements_history WHERE SQL_TEXT LIKE '%Pencil%${suffix}%'`,
      );
      expect(history).toEqual([]);
    }
    await apply({ kind: 'grantRole', role: { name: readers }, member: user(app), admin: true });
    const listed = await principalsMysql(admin);
    for (const principal of listed) DbPrincipalSchema.parse(principal);
    expect(listed.find((principal) => principal.name === app)).toMatchObject({
      host: '%',
      kind: 'user',
      canLogin: false,
      locked: true,
      attributes: { maxQueriesPerHour: 100, maxUserConnections: 3, expiresAfterDays: 30 },
      memberOf: [{ role: readers, admin: true, inherit: null, set: null }],
    });
    expect(listed.find((principal) => principal.name === readers)).toMatchObject({
      kind: 'role',
      canLogin: false,
      host: mariadb ? null : '%',
    });
  });

  it('signs in with the password it was given, once unlocked', async () => {
    await apply({ kind: 'alterPrincipal', name: app, host: '%', patch: { canLogin: true } });
    const signedIn = await open({ user: app, password });
    expect((await signedIn.query('SELECT CURRENT_USER()'))[0]?.[0]).toBe(`${app}@%`);
  });

  it('lists grants as SHOW GRANTS shows them (USR-3)', async () => {
    await apply({
      kind: 'grant',
      grants: [
        grant({}),
        grant({ privilege: 'INSERT', grantable: true }),
        grant({ object: { kind: 'global', name: null, pattern: null }, privilege: 'PROCESS' }),
        grant({
          object: {
            kind: 'object',
            ref: { connectionId: '', database, schema: null, name: 'orders', kind: 'table' },
          },
          privilege: 'UPDATE',
        }),
      ],
    });
    const grants = await privilegesMysql(admin, { principal: user(app) });
    for (const entry of grants) PrivilegeGrantSchema.parse(entry);
    const shown = await showGrants(app);
    expect(shown).toMatch(/GRANT PROCESS ON \*\.\*/);
    expect(grants).toContainEqual(
      expect.objectContaining({
        privilege: 'PROCESS',
        object: { kind: 'global', name: null, pattern: null },
      }),
    );
    expect(shown).toMatch(/GRANT SELECT, INSERT ON `sec\\_\w+\\_db`\.\* TO .*WITH GRANT OPTION/);
    expect(grants).toContainEqual(
      expect.objectContaining({
        privilege: 'SELECT',
        object: { kind: 'database', name: database, pattern: null },
      }),
    );
    expect(grants.filter((entry) => entry.grantable).map((entry) => entry.privilege)).toEqual(
      expect.arrayContaining(['INSERT']),
    );
    expect(shown).toMatch(/GRANT UPDATE ON `sec_\w+_db`\.`orders`/);
    expect(grants.find((entry) => entry.privilege === 'UPDATE')?.object).toMatchObject({
      kind: 'object',
      ref: { database, name: 'orders', kind: 'table' },
    });
  });

  it('a grant on a database with _ in its name doesn’t reach the database it would match', async () => {
    const signedIn = await open({ user: app, password });
    await expect(signedIn.query(`SELECT * FROM \`${database}\`.orders`)).resolves.toEqual([]);
    await expect(signedIn.query(`SELECT * FROM \`${lookalike}\`.orders`)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });

  it('revokes the grant option alone, then the privileges', async () => {
    await apply({ kind: 'revoke', grants: [grant({ privilege: 'INSERT', grantable: true })] });
    expect(await showGrants(app)).not.toMatch(/WITH GRANT OPTION/);
    await apply({ kind: 'revoke', grants: [grant({}), grant({ privilege: 'INSERT' })] });
    expect(await showGrants(app)).not.toMatch(/SELECT, INSERT ON/);
  });

  it('an account that can’t read mysql.user lists only itself, and says why', async () => {
    await apply({
      kind: 'createPrincipal',
      principal: { name: plain, host: '%', kind: 'user', canLogin: true, attributes: {}, password },
    });
    const limited = await open({ user: plain, password });
    expect(await currentAccountMysql(limited)).toEqual({
      principal: { name: plain, host: '%' },
      limitedBy: mariadb ? 'SELECT on mysql.global_priv' : 'SELECT on mysql.user',
    });
    expect((await principalsMysql(limited)).map((principal) => principal.name)).toEqual([plain]);
    expect(await privilegesMysql(limited, {})).toEqual([]);
  });

  it('sets a new password the account then signs in with', async () => {
    const next = `${password}-2`;
    await apply({ kind: 'setPassword', name: plain, host: '%', password: next });
    const signedIn = await open({ user: plain, password: next });
    expect((await signedIn.query('SELECT 1'))[0]?.[0]).toBe(1);
  });

  it('takes no placeholder for a password, which is why the dialect writes a literal', async () => {
    await expect(admin.query("PREPARE suite_s FROM 'CREATE USER ? IDENTIFIED BY ?'")).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });

  it('revokes a role, then drops', async () => {
    await apply({ kind: 'revokeRole', role: { name: readers }, member: user(app) });
    await apply({ kind: 'dropPrincipal', name: plain, host: '%' });
    await apply({ kind: 'dropPrincipal', name: readers, ...(mariadb ? {} : { host: '%' }) });
    const names = (await principalsMysql(admin)).map((principal) => principal.name);
    expect(names).not.toContain(plain);
    expect(names).not.toContain(readers);
  });
});
