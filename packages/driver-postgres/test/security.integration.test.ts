import { randomBytes } from 'node:crypto';

import {
  DbPrincipalSchema,
  PRINCIPAL_CONFIG_MAX,
  PrivilegeGrantSchema,
  type ObjectRef,
  type PrivilegeGrant,
  type SecurityOperation,
} from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { postgresDialectFor } from '../src/dialect';
import { currentAccountPostgres, principalsPostgres, privilegesPostgres } from '../src/security';
import { scramVerifier } from '../src/security/scram';
import type { PostgresSession } from '../src/session';
import { SETUP_SQL } from './conformance.fixture';
import { run, scalar, scratchDatabase, SERVERS, type Server } from './support';

// Roles and privileges against the published servers (WP 5.11 plan, Tasks 2.1 and 2.2; needs pnpm test:env:up, so it
// runs in the daily dev run). Changes go through the dialect's statements, as the core runs them after the gate. The
// listings are compared with the server's own views (USR-3); a password never reaches the server as text (USR-2): what
// pg_stat_activity shows of the statement holds the verifier, and the verifier is the one the server would store.
// The conformance `principals` group covers the rest.

describe.each(SERVERS)('roles and privileges on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let admin: PostgresSession;
  let watcher: PostgresSession;
  const sessions: PostgresSession[] = [];
  const suffix = randomBytes(4).toString('hex');
  // Roles are server-wide, so their names are unique to the run (04 §2.4).
  const name = (what: string) => `suite_sec_${what}_${suffix}`;
  const app = name('app');
  const readers = name('readers');
  const plain = name('plain');
  const owner = name('owner');
  const roles = [app, readers, plain, owner, `${app}_renamed`];
  const password = `Pencil-${suffix}`;

  const open = async (overrides: Parameters<typeof db.connect>[0] = {}): Promise<PostgresSession> => {
    const session = await db.connect(overrides);
    sessions.push(session);
    return session;
  };
  /** Runs an operation's statements on `on`, as the core does after the gate. */
  async function apply(op: SecurityOperation, on: PostgresSession = admin): Promise<void> {
    // The dialect of the session that runs it, as the core builds it.
    const built = postgresDialectFor(on.server).security?.(op);
    if (!built) throw new Error('The Postgres dialect has no security DDL');
    for (const statement of built.statements) await run(on, statement.sql);
  }
  const principal = async (role: string) =>
    (await principalsPostgres(admin)).find((found) => found.name === role);
  const table = (relation: string): ObjectRef => ({
    connectionId: '',
    database: db.name,
    schema: 'public',
    name: relation,
    kind: 'table',
  });
  const grant = (patch: Partial<PrivilegeGrant>): PrivilegeGrant => ({
    principal: { name: app },
    privilege: 'SELECT',
    grantable: false,
    grantor: null,
    object: { kind: 'object', ref: table('suite_customers') },
    ...patch,
  });

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-security');
    admin = await open();
    watcher = await open();
    for (const sql of SETUP_SQL) await run(admin, sql);
  }, 60_000);

  afterAll(async () => {
    for (const session of sessions) await session.close().catch(() => undefined);
    for (const role of roles) {
      await run(admin, `DROP OWNED BY ${role}`).catch(() => undefined);
      await run(admin, `DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
    await db.drop();
  });

  it('creates a login role with a verifier, which then signs in with its password', async () => {
    await apply({
      kind: 'createPrincipal',
      principal: { name: app, kind: 'user', canLogin: true, attributes: { connectionLimit: 3 }, password },
    });
    const listed = await principal(app);
    expect(DbPrincipalSchema.parse(listed)).toMatchObject({
      kind: 'user',
      canLogin: true,
      attributes: { connectionLimit: 3, superuser: false },
    });
    const signedIn = await open({ user: app, password });
    expect(await currentAccountPostgres(signedIn)).toEqual({ principal: { name: app }, limitedBy: null });
  });

  it('never sends the password itself: the server sees a verifier', async () => {
    await apply({ kind: 'setPassword', name: app, password });
    // An idle session's query column holds the last statement it ran.
    const seen = await scalar(watcher, `SELECT query FROM pg_stat_activity WHERE pid = ${admin.backendId}`);
    expect(String(seen)).toMatch(/PASSWORD 'SCRAM-SHA-256\$4096:/);
    expect(String(seen)).not.toContain(password);
  });

  it('computes the verifier the server computes for the same salt', async () => {
    await run(admin, `CREATE ROLE ${plain} LOGIN PASSWORD 'pencil'`);
    const stored = String(
      await scalar(admin, `SELECT rolpassword FROM pg_authid WHERE rolname = '${plain}'`),
    );
    const match = /^SCRAM-SHA-256\$(\d+):([^$]+)\$/.exec(stored);
    expect(match).not.toBeNull();
    const [, iterations = '', salt = ''] = match ?? [];
    expect(scramVerifier('pencil', Buffer.from(salt, 'base64'), Number(iterations))).toBe(stored);
  });

  it('lists grants as information_schema and has_*_privilege see them (USR-3)', async () => {
    await apply({
      kind: 'createPrincipal',
      principal: { name: readers, kind: 'role', canLogin: false, attributes: {} },
    });
    await apply({
      kind: 'grant',
      grants: [
        grant({ principal: { name: readers } }),
        grant({ principal: { name: readers }, privilege: 'INSERT', grantable: true }),
        grant({
          principal: { name: readers },
          privilege: 'USAGE',
          object: { kind: 'schema', name: 'public', pattern: null },
        }),
        grant({
          principal: { name: readers },
          privilege: 'CONNECT',
          object: { kind: 'database', name: db.name, pattern: null },
        }),
      ],
    });
    const listed = await privilegesPostgres(admin, { principal: { name: readers } });
    for (const entry of listed) expect(PrivilegeGrantSchema.safeParse(entry).success).toBe(true);
    const onTables = listed
      .filter((entry) => entry.object.kind === 'object')
      .map((entry) => [
        entry.object.kind === 'object' ? entry.object.ref.name : '',
        entry.privilege,
        entry.grantable,
      ])
      .sort();
    const { rows } = await run(
      admin,
      `SELECT table_name, privilege_type, is_grantable = 'YES' FROM information_schema.table_privileges
       WHERE grantee = '${readers}' ORDER BY 1, 2`,
    );
    expect(onTables).toEqual(rows.map((row) => [row[0], row[1], row[2]]).sort());
    expect(await scalar(admin, `SELECT has_schema_privilege('${readers}', 'public', 'USAGE')`)).toBe(true);
    expect(await scalar(admin, `SELECT has_database_privilege('${readers}', '${db.name}', 'CONNECT')`)).toBe(
      true,
    );
    expect(listed.some((entry) => entry.object.kind === 'schema' && entry.object.database === db.name)).toBe(
      true,
    );
    // A table's scope lists its grants only; the schema's, everything in it.
    const onTable = await privilegesPostgres(admin, { object: table('suite_customers') });
    expect(onTable.every((entry) => entry.object.kind === 'object')).toBe(true);
    const inSchema = await privilegesPostgres(admin, {
      object: { connectionId: '', database: db.name, schema: null, name: 'public', kind: 'schema' },
    });
    expect(inSchema.some((entry) => entry.object.kind === 'schema')).toBe(true);
    expect(inSchema.some((entry) => entry.object.kind === 'object')).toBe(true);
  });

  it('revokes the grant option alone, then the privilege', async () => {
    await apply({
      kind: 'revoke',
      grants: [grant({ principal: { name: readers }, privilege: 'INSERT', grantable: true })],
    });
    const kept = await privilegesPostgres(admin, {
      principal: { name: readers },
      object: table('suite_customers'),
    });
    expect(kept.find((entry) => entry.privilege === 'INSERT')).toMatchObject({ grantable: false });
    await apply({ kind: 'revoke', grants: [grant({ principal: { name: readers }, privilege: 'INSERT' })] });
    const gone = await privilegesPostgres(admin, {
      principal: { name: readers },
      object: table('suite_customers'),
    });
    expect(gone.some((entry) => entry.privilege === 'INSERT')).toBe(false);
  });

  it('grants every table of a schema to PUBLIC, and lists PUBLIC as public', async () => {
    const everything = { kind: 'schema' as const, name: 'public', pattern: '*' };
    await apply({ kind: 'grant', grants: [grant({ principal: { name: 'public' }, object: everything })] });
    const listed = await privilegesPostgres(admin, {
      principal: { name: 'public' },
      object: table('suite_customers'),
    });
    expect(listed.some((entry) => entry.privilege === 'SELECT')).toBe(true);
    await apply({ kind: 'revoke', grants: [grant({ principal: { name: 'public' }, object: everything })] });
  });

  it('grants and revokes membership, with its options where the server has them', async () => {
    const options = (admin.server.versionNumber ?? 0) >= 160000;
    await apply({
      kind: 'grantRole',
      role: { name: readers },
      member: { name: app },
      admin: true,
      ...(options ? { inherit: false, set: true } : {}),
    });
    expect((await principal(app))?.memberOf).toEqual([
      { role: readers, admin: true, inherit: options ? false : null, set: options ? true : null },
    ]);
    await apply({ kind: 'revokeRole', role: { name: readers }, member: { name: app }, admin: true });
    expect((await principal(app))?.memberOf[0]).toMatchObject({ role: readers, admin: false });
    await apply({ kind: 'revokeRole', role: { name: readers }, member: { name: app } });
    expect((await principal(app))?.memberOf).toEqual([]);
  });

  it('sets a list setting as the server lists it back, and resets it', async () => {
    const value = 'app, "$user", public';
    await apply({ kind: 'setConfig', name: app, parameter: 'search_path', value });
    expect((await principal(app))?.config).toEqual([{ parameter: 'search_path', value }]);
    await apply({ kind: 'setConfig', name: app, parameter: 'search_path', value: null });
    expect((await principal(app))?.config).toBeUndefined();
  });

  it('alters and renames a role', async () => {
    await apply({
      kind: 'alterPrincipal',
      name: app,
      patch: { canLogin: false, attributes: { validUntil: '2030-01-01' } },
    });
    expect(await principal(app)).toMatchObject({ canLogin: false, kind: 'role' });
    expect((await principal(app))?.passwordExpiresAt).toMatch(/^2030-01-01|^2029-12-31/);
    await apply({ kind: 'alterPrincipal', name: app, patch: { name: `${app}_renamed`, canLogin: true } });
    expect(await principal(`${app}_renamed`)).toMatchObject({ canLogin: true });
    await apply({ kind: 'alterPrincipal', name: `${app}_renamed`, patch: { name: app } });
  });

  it('names the privilege a plain role lacks to create roles', async () => {
    const signedIn = await open({ user: app, password });
    await expect(
      apply(
        {
          kind: 'createPrincipal',
          principal: { name: name('denied'), kind: 'role', canLogin: false, attributes: {} },
        },
        signedIn,
      ),
    ).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { reason: 'missingPrivilege', privilege: 'CREATEROLE' },
    });
  });

  it('refuses to drop a role that owns objects, then drops it after reassigning them', async () => {
    await apply({
      kind: 'createPrincipal',
      principal: { name: owner, kind: 'role', canLogin: false, attributes: {} },
    });
    await run(admin, `CREATE TABLE suite_owned_${suffix} (id int)`);
    await run(admin, `ALTER TABLE suite_owned_${suffix} OWNER TO ${owner}`);
    await expect(apply({ kind: 'dropPrincipal', name: owner })).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { reason: 'hasDependents' },
    });
    const self = (await currentAccountPostgres(admin)).principal.name;
    await apply({ kind: 'dropPrincipal', name: owner, reassignTo: self });
    expect(await principal(owner)).toBeUndefined();
    expect(
      await scalar(admin, `SELECT tableowner FROM pg_tables WHERE tablename = 'suite_owned_${suffix}'`),
    ).toBe(self);
  });

  it('lists a role with more settings than the contract carries, and odd custom ones (review of #227)', async () => {
    const crowded = name('crowded');
    roles.push(crowded);
    await apply({
      kind: 'createPrincipal',
      principal: { name: crowded, kind: 'role', canLogin: false, attributes: {} },
    });
    for (let i = 0; i < PRINCIPAL_CONFIG_MAX + 5; i++)
      await run(admin, `ALTER ROLE ${crowded} SET suite.p${i} = 'v'`);
    await run(admin, `ALTER ROLE ${crowded} SET "suite.x$y" = '1'`);
    const listed = await principal(crowded);
    expect(DbPrincipalSchema.safeParse(listed).success).toBe(true);
    expect(listed?.config).toHaveLength(PRINCIPAL_CONFIG_MAX);
  });

  it('hashes an ASCII password with control characters as a verifier, which signs in', async () => {
    const tabbed = `Tab\t${suffix}`;
    await apply({ kind: 'setPassword', name: app, password: tabbed });
    const stored = String(await scalar(admin, `SELECT rolpassword FROM pg_authid WHERE rolname = '${app}'`));
    expect(stored).toMatch(/^SCRAM-SHA-256\$/);
    await open({ user: app, password: tabbed });
    await apply({ kind: 'setPassword', name: app, password });
  });

  it('hashes with the session’s scram_iterations from Postgres 16 (review of #227)', async (test) => {
    if ((admin.server.versionNumber ?? 0) < 160000) test.skip('scram_iterations arrived in Postgres 16');
    await run(admin, `ALTER ROLE ${app} SET scram_iterations = 8192`);
    try {
      // A role may change its own password; its session reads the setting at connect.
      const self = await open({ user: app, password });
      await apply({ kind: 'setPassword', name: app, password }, self);
      const stored = String(
        await scalar(admin, `SELECT rolpassword FROM pg_authid WHERE rolname = '${app}'`),
      );
      expect(stored).toMatch(/^SCRAM-SHA-256\$8192:/);
    } finally {
      await run(admin, `ALTER ROLE ${app} RESET scram_iterations`);
    }
  });

  it('never lists a password or a verifier', async () => {
    for (const listed of await principalsPostgres(admin))
      expect(JSON.stringify(listed)).not.toMatch(/SCRAM-SHA-256|md5[0-9a-f]{32}/);
  });
});
