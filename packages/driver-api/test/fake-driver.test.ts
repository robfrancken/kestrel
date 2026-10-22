import {
  PASSWORD_MASK,
  SecurityCapabilitiesSchema,
  type CellValue,
  type ObjectRef,
  type PrivilegeGrant,
  type SecurityOperation,
  type SuiteError,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createFakeDialect, createFakeDriver, fakeSql, type ConnectParams, type DriverSession } from '../src';

// FakeDriver's own behaviour beyond the shared suite: the knobs core tests use (latency, failure injection, lost
// connections, timeouts, aborts) and the readable SQL its dialect writes.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'u',
  password: null,
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  ...overrides,
});

async function query(
  session: DriverSession,
  sql: string,
  signal = new AbortController().signal,
  params?: readonly CellValue[],
) {
  const rows: CellValue[][] = [];
  const result = await session.execute(sql, {
    signal,
    params,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  });
  return { rows, result };
}

const open = async (overrides: Partial<ConnectParams> = {}) => {
  const fake = createFakeDriver();
  const session = await fake.descriptor.connect(params(overrides), new AbortController().signal);
  return { fake, session };
};

describe('FakeDriver', () => {
  it('fails the next connect once with an injected error', async () => {
    const fake = createFakeDriver();
    const error: SuiteError = { code: 'CONNECTION_REFUSED', message: 'refused', retryable: true };
    fake.server.failures.connect = error;
    await expect(fake.descriptor.connect(params(), new AbortController().signal)).rejects.toMatchObject(
      error,
    );
    await expect(fake.descriptor.connect(params(), new AbortController().signal)).resolves.toBeDefined();
  });

  it('fails statements an injected matcher picks', async () => {
    const { fake, session } = await open();
    fake.server.failures.execute = (sql) =>
      sql.includes('42')
        ? { code: 'QUERY_ERROR', message: 'boom', engineCode: 'XX000', retryable: false }
        : null;
    await expect(query(session, 'SELECT 42')).rejects.toMatchObject({ code: 'QUERY_ERROR', message: 'boom' });
    await expect(query(session, 'SELECT 1')).resolves.toMatchObject({ rows: [[1]] });
  });

  it('adds latency to every statement', async () => {
    const { fake, session } = await open();
    fake.server.options.latencyMs = 60;
    const started = performance.now();
    await query(session, 'SELECT 1');
    expect(performance.now() - started).toBeGreaterThanOrEqual(55);
  });

  it('fails running and later statements with CONNECTION_LOST when the server drops sessions', async () => {
    const { fake, session } = await open();
    const running = query(session, fakeSql.sleep(5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    fake.server.dropAllSessions();
    await expect(running).rejects.toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
    expect(session.isAlive()).toBe(false);
    await expect(query(session, 'SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(fake.server.openSessions()).toBe(0);
  });

  it('cancels a statement when its signal aborts', async () => {
    const { session } = await open();
    const controller = new AbortController();
    const running = query(session, fakeSql.sleep(5), controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED', engineCode: '57014' });
  });

  it('times out a statement that runs past statementTimeoutMs', async () => {
    const { session } = await open({ statementTimeoutMs: 30 });
    await expect(query(session, fakeSql.sleep(5))).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('reports a syntax error on a later line with its line and column', async () => {
    const { session } = await open();
    await expect(query(session, 'SELECT 1,\n  oops')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      position: { offset: 12, line: 2, column: 3 },
    });
  });

  it('refuses a second statement while one is running', async () => {
    const { session } = await open();
    const running = query(session, fakeSql.sleep(0.05));
    await expect(query(session, 'SELECT 1')).rejects.toMatchObject({ code: 'INTERNAL' });
    await running;
  });

  it('binds ? parameters in order, never as SQL, and leaves a quoted ? alone', async () => {
    const { session } = await open();
    const big: CellValue = { $t: 'bigint', v: '9007199254740993' };
    const sneaky = "x', 'y";
    const { rows } = await query(session, "SELECT ?, '?' AS q, ? AS b, ?", undefined, [big, true, sneaky]);
    expect(rows).toEqual([[big, '?', true, sneaky]]);
  });

  it('rejects INVALID_INPUT when the parameters and placeholders differ in number', async () => {
    const { session } = await open();
    const invalid = { code: 'INVALID_INPUT' };
    await expect(query(session, 'SELECT ?, ?', undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, 'SELECT ?', undefined, [1, 2])).rejects.toMatchObject(invalid);
    await expect(query(session, 'SELECT ?')).rejects.toMatchObject(invalid);
    await expect(query(session, 'BEGIN', undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, fakeSql.sleep(0), undefined, [1])).rejects.toMatchObject(invalid);
    const ref = { schema: 'public', name: 'never_made' };
    await expect(query(session, fakeSql.generate(ref, 1), undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, fakeSql.generate(ref, 1))).resolves.toBeDefined();
  });

  it('lists the tables of one schema with tables(), in one statement', async () => {
    const { session } = await open();
    const dialect = createFakeDialect();
    for (const sql of dialect.structure({ kind: 'createSchema', database: null, name: 'other' }, null)
      .statements)
      await query(session, sql);
    await query(session, fakeSql.generate({ schema: 'public', name: 'here' }, 1));
    await query(session, fakeSql.generate({ schema: 'other', name: 'there' }, 1));
    let statements = 0;
    const tables = await session.introspector.tables?.(
      { database: 'postgres', schema: 'other' },
      { onStatement: () => statements++ },
    );
    expect(tables?.map((t) => t.ref)).toEqual([
      { connectionId: '', database: 'postgres', schema: 'other', name: 'there', kind: 'table' },
    ]);
    expect(statements).toBe(1);
  });

  it('has no tables() when the server is made without bulk introspection', async () => {
    const fake = createFakeDriver({ bulkTables: false });
    const session = await fake.descriptor.connect(params(), new AbortController().signal);
    expect('tables' in session.introspector).toBe(false);
    expect('tables' in (await open()).session.introspector).toBe(true);
  });

  it('parses fake:// URLs without keeping the password', () => {
    const { descriptor } = createFakeDriver();
    expect(descriptor.parseUrl('fake://ada:secret@localhost/shop')).toEqual({
      draft: { engine: 'fake', user: 'ada', database: 'shop' },
      warnings: ['The password in the URL was ignored; enter it in the password field.'],
    });
    expect(() => descriptor.parseUrl('postgres://x')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});

describe('the fake dialect', () => {
  const dialect = createFakeDialect();
  const ref = { connectionId: '', database: null, schema: 'public', name: 'we"ird', kind: 'table' as const };

  it('binds positional ? parameters (WP 4.1, for WP 5.13)', () => {
    expect(dialect.parameterStyle).toBe('questionMark');
  });

  it('quotes every identifier and escapes literals', () => {
    expect(dialect.quoteIdentifier('a"b')).toBe('"a""b"');
    expect(dialect.qualify(ref)).toBe('"public"."we""ird"');
    expect(dialect.literal("it's")).toBe("'it''s'");
    expect(dialect.literal(null)).toBe('NULL');
    expect(dialect.literal({ $default: true })).toBe('DEFAULT');
    expect(dialect.literal({ $t: 'date', v: '2026-09-30' })).toBe("DATE '2026-09-30'");
    expect(() => dialect.literal({ $t: 'binary', size: 3, hex: 'abc' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('writes readable SELECTs with escaped LIKE patterns', () => {
    const sql = dialect.select({
      ref,
      columns: ['id'],
      filters: {
        type: 'group',
        id: 'g',
        enabled: true,
        op: 'and',
        items: [
          { type: 'condition', id: 'c', enabled: true, column: 'name', operator: 'contains', value: '50%_' },
        ],
      },
      sort: [{ column: 'id', direction: 'desc' }],
      limit: 10,
      offset: 20,
    });
    expect(sql.split('\n')[0]).toBe(
      `SELECT "id" FROM "public"."we""ird" WHERE "name" ILIKE '%50\\%\\_%' ESCAPE '\\' ORDER BY "id" DESC LIMIT 10 OFFSET 20`,
    );
  });
});

describe('the fake security DDL and admin methods (WP 4.1)', () => {
  const dialect = createFakeDialect();

  it('quotes role names and escapes values, and masks passwords in display text and the trailer', () => {
    const { statements } = dialect.security?.({
      kind: 'setPassword',
      name: 'we"ird',
      password: "it's-s3cret",
    }) ?? {
      statements: [],
    };
    expect(statements).toHaveLength(1);
    const [statement] = statements;
    expect(statement?.sql.split('\n')[0]).toBe(`ALTER ROLE "we""ird" WITH PASSWORD 'it''s-s3cret'`);
    expect(statement?.display).toBe(`ALTER ROLE "we""ird" WITH PASSWORD ${PASSWORD_MASK}`);
    expect(statement?.sql.split('\n').slice(1).join('\n')).not.toContain('s3cret');
  });

  it('refuses a privilege that is not plain keywords', () => {
    const grant = (privilege: string) =>
      dialect.security?.({
        kind: 'grant',
        grants: [
          {
            principal: { name: 'app' },
            privilege,
            grantable: false,
            grantor: null,
            object: { kind: 'schema', name: 'public', pattern: null },
          },
        ],
      });
    expect(grant('USAGE')?.statements[0]?.display).toBe('GRANT USAGE ON SCHEMA "public" TO "app"');
    expect(() => grant('SELECT; DROP TABLE x')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('quotes each part of a dotted parameter and of a grant pattern, but not *', () => {
    const config = dialect.security?.({
      kind: 'setConfig',
      name: 'app',
      parameter: 'pg_stat_statements.track',
      value: 'all',
    });
    expect(config?.statements[0]?.display).toBe(`ALTER ROLE "app" SET "pg_stat_statements"."track" = 'all'`);
    const grant = (pattern: string) =>
      dialect.security?.({
        kind: 'grant',
        grants: [
          {
            principal: { name: 'app', host: '%' },
            privilege: 'USAGE',
            grantable: false,
            grantor: null,
            object: { kind: 'schema', name: null, pattern },
          },
        ],
      }).statements[0]?.display;
    expect(grant('we"ird.*')).toBe('GRANT USAGE ON SCHEMA "we""ird".* TO "app"');
    expect(grant('*')).toBe('GRANT USAGE ON SCHEMA * TO "app"');
  });

  it('never sets a password through alterPrincipal', () => {
    const patch = { canLogin: true, password: 'sneaky' } as { canLogin: boolean };
    const { statements } = dialect.security?.({ kind: 'alterPrincipal', name: 'app', patch }) ?? {
      statements: [],
    };
    expect(statements.map((statement) => statement.sql).join('\n')).not.toContain('sneaky');
  });

  it('plans a read without running it, and ANALYZE runs it', async () => {
    const { descriptor, server } = createFakeDriver();
    const session = await descriptor.connect(params(), new AbortController().signal);
    await query(session, fakeSql.generate({ schema: 'public', name: 'big' }, 50));
    const sql = dialect.count({
      ref: { connectionId: '', database: null, schema: 'public', name: 'big', kind: 'table' },
      filters: null,
    });
    const plan = await descriptor.explainPlan?.(session, sql, {
      analyze: false,
      signal: new AbortController().signal,
    });
    expect(plan?.root).toMatchObject({
      type: 'Aggregate',
      children: [{ type: 'Seq Scan', estimatedRows: 50 }],
    });
    expect(plan?.analyzed).toBe(false);
    const analyzed = await descriptor.explainPlan?.(session, sql, {
      analyze: true,
      signal: new AbortController().signal,
    });
    expect(analyzed).toMatchObject({ analyzed: true, root: { actualRows: 1, loops: 1 } });
    expect(server.openSessions()).toBe(1);
  });

  it('sees every session in full, on a server that is not a managed one (WP 5.10 K1, K2)', async () => {
    const { descriptor } = createFakeDriver();
    const session = await descriptor.connect(params(), new AbortController().signal);
    expect(await descriptor.serverStatus?.(session)).toMatchObject({ limitedBy: null });
    expect(session.server.managed ?? null).toBeNull();
  });

  it('kills a session only while it is the one that started then (WP 5.10, review of #198)', async () => {
    const { descriptor, server } = createFakeDriver();
    const connect = () => descriptor.connect(params(), new AbortController().signal);
    const dialect = descriptor.createDialect(null);
    const [victim, aux] = [await connect(), await connect()];
    const id = victim.backendId ?? '';
    const started = server.session(id)?.startedAt ?? '';
    const kill = async (backendStartedAt?: string) =>
      (
        await query(
          aux,
          dialect.kill?.({
            processId: id,
            mode: 'connection',
            ...(backendStartedAt ? { backendStartedAt } : {}),
          }) ?? '',
        )
      ).rows;
    // Another session took the id: the statement answers false and ends nothing.
    expect(await kill('2000-01-01T00:00:00.000Z')).toEqual([[false]]);
    expect(victim.isAlive()).toBe(true);
    expect(await kill(started)).toEqual([[true]]);
    expect(victim.isAlive()).toBe(false);
    // Without a start, it ends whatever has the id; with none, it answers false.
    expect(await kill()).toEqual([[false]]);
    expect(dialect.kill?.({ processId: '7', mode: 'query', backendStartedAt: "x'y" })).toBe(
      "SELECT fake_cancel('7', 'x''y')",
    );
  });

  it('kills only the session it names, with the id as a literal', async () => {
    const { descriptor, server } = createFakeDriver();
    const connect = () => descriptor.connect(params(), new AbortController().signal);
    const dialect = descriptor.createDialect(null);
    const [keep, victim, aux] = [await connect(), await connect(), await connect()];
    const kill = (processId: string, mode: 'query' | 'connection') => {
      const sql = dialect.kill?.({ processId, mode }) ?? '';
      return aux.execute(sql, {
        signal: new AbortController().signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
    };
    expect(dialect.kill?.({ processId: "1'); DROP", mode: 'query' })).toBe(
      "SELECT fake_cancel('1''); DROP')",
    );
    await kill(victim.backendId ?? '', 'connection');
    expect(victim.isAlive()).toBe(false);
    expect(keep.isAlive()).toBe(true);
    expect(server.openSessions()).toBe(2);
    // A process id goes into the kill statement as a literal, so a quote can't end it.
    await expect(kill("1'); DROP", 'query')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(keep.isAlive()).toBe(true);
  });
});

describe('the fake’s accounts (WP 5.11 PR 1)', () => {
  const table: ObjectRef = {
    connectionId: '',
    database: 'postgres',
    schema: 'public',
    name: 'orders',
    kind: 'table',
  };
  const grant = (object: PrivilegeGrant['object'], patch: Partial<PrivilegeGrant> = {}): PrivilegeGrant => ({
    principal: { name: 'app' },
    privilege: 'SELECT',
    grantable: false,
    grantor: null,
    object,
    ...patch,
  });
  /** Runs an operation's statements, as the core would after the gate. */
  async function apply(session: DriverSession, op: SecurityOperation): Promise<void> {
    const built = createFakeDialect().security?.(op);
    if (!built) throw new Error('no security DDL');
    for (const statement of built.statements) await query(session, statement.sql);
  }
  const display = (op: SecurityOperation) =>
    createFakeDialect()
      .security?.(op)
      .statements.map((statement) => statement.display);

  it('names the account a session signs in as, which it lists', async () => {
    const { descriptor } = createFakeDriver();
    const session = await descriptor.connect(params({ user: 'u' }), new AbortController().signal);
    expect(await descriptor.currentAccount?.(session)).toEqual({ principal: { name: 'u' }, limitedBy: null });
    const listed = (await descriptor.principals?.(session)) ?? [];
    expect(listed.find((principal) => principal.name === 'u')).toMatchObject({
      kind: 'user',
      canLogin: true,
    });
    const anonymous = await descriptor.connect(params({ user: null }), new AbortController().signal);
    expect(await descriptor.currentAccount?.(anonymous)).toEqual({
      principal: { name: 'postgres' },
      limitedBy: null,
    });
  });

  it('lists a role’s own settings', async () => {
    const {
      fake: { descriptor },
      session,
    } = await open();
    await apply(session, {
      kind: 'createPrincipal',
      principal: { name: 'app', kind: 'role', canLogin: false, attributes: {} },
    });
    await apply(session, { kind: 'setConfig', name: 'app', parameter: 'search_path', value: 'app, public' });
    const app = (await descriptor.principals?.(session))?.find((principal) => principal.name === 'app');
    expect(app?.config).toEqual([{ parameter: 'search_path', value: 'app, public' }]);
  });

  it('scopes privileges to a database or a schema, and everything in it', async () => {
    const {
      fake: { descriptor },
      session,
    } = await open();
    await apply(session, {
      kind: 'createPrincipal',
      principal: { name: 'app', kind: 'role', canLogin: false, attributes: {} },
    });
    const onTable = grant({ kind: 'object', ref: table });
    const onSchema = grant({ kind: 'schema', name: 'public', pattern: null }, { privilege: 'USAGE' });
    const onDatabase = grant({ kind: 'database', name: 'postgres', pattern: null }, { privilege: 'CONNECT' });
    await apply(session, { kind: 'grant', grants: [onTable, onSchema, onDatabase] });
    const privileges = (object: ObjectRef) =>
      descriptor.privileges?.(session, { object }).then((grants) => grants.map((g) => g.privilege).sort());
    expect(await privileges(table)).toEqual(['SELECT']);
    expect(await privileges({ ...table, schema: null, name: 'public', kind: 'schema' })).toEqual([
      'SELECT',
      'USAGE',
    ]);
    expect(
      await privileges({ ...table, database: null, schema: null, name: 'postgres', kind: 'database' }),
    ).toEqual(['CONNECT', 'SELECT', 'USAGE']);
  });

  it('revokes only the grant option of a grantable grant', async () => {
    const {
      fake: { descriptor },
      session,
    } = await open();
    await apply(session, {
      kind: 'createPrincipal',
      principal: { name: 'app', kind: 'role', canLogin: false, attributes: {} },
    });
    const grantable = grant({ kind: 'object', ref: table }, { grantable: true });
    await apply(session, { kind: 'grant', grants: [grantable] });
    expect(display({ kind: 'revoke', grants: [grantable] })).toEqual([
      'REVOKE GRANT OPTION FOR SELECT ON TABLE "public"."orders" FROM "app"',
    ]);
    await apply(session, { kind: 'revoke', grants: [grantable] });
    expect(await descriptor.privileges?.(session, { principal: { name: 'app' } })).toMatchObject([
      { privilege: 'SELECT', grantable: false },
    ]);
  });

  it('writes PUBLIC, and every table or sequence of a schema', () => {
    const everything = { kind: 'schema' as const, name: 'public', pattern: '*' };
    expect(
      display({ kind: 'grant', grants: [grant(everything, { principal: { name: 'public' } })] }),
    ).toEqual(['GRANT SELECT ON ALL TABLES IN SCHEMA "public" TO PUBLIC']);
    expect(display({ kind: 'grant', grants: [grant(everything, { privilege: 'USAGE' })] })).toEqual([
      'GRANT USAGE ON ALL SEQUENCES IN SCHEMA "public" TO "app"',
    ]);
  });

  it('masks a password as something that is not SQL', () => {
    const shown = display({
      kind: 'createPrincipal',
      principal: { name: 'app', kind: 'user', canLogin: true, attributes: {}, password: 'pencil' },
    });
    expect(shown).toEqual([`CREATE ROLE "app" WITH LOGIN PASSWORD ${PASSWORD_MASK}`]);
  });

  it('declares what it can do with accounts', () => {
    const { descriptor } = createFakeDriver();
    expect(SecurityCapabilitiesSchema.parse(descriptor.info.capabilities.security)).toBeTruthy();
    expect(
      descriptor.capabilitiesFor({ version: 'Fake 1.0', versionNumber: null, flavor: null }).security,
    ).toEqual(descriptor.info.capabilities.security);
  });
});
