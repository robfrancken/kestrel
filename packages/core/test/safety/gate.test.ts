import type { ConfirmationRequired, ConnectionConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createMemoryStore } from '#core/index';
import { createSafetyGate, dialectFromEngine, engineDialect, summarize } from '#core/runtime/safety';
import { createDriverRegistry } from '#core/server/drivers';
import { connectionConfig } from '../runtime/fakes';

// The safety gate (spec 01 §4.5, 02 §6.3; acceptance criterion 2): check, confirmationFor and their tokens.

function setup(config: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {}) {
  let at = Date.parse('2026-10-09T10:00:00Z');
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ safeMode: 'confirmWrites', ...config }));
  const now = () => new Date(at);
  const gate = createSafetyGate({ store, now });
  return { store, gate, now, advance: (ms: number) => (at += ms) };
}

const DELETE = summarize('DELETE FROM t WHERE id = 1', 'generic');
const SELECT = summarize('SELECT 1', 'generic');
const input = (overrides: Partial<Parameters<ReturnType<typeof createSafetyGate>['check']>[0]> = {}) => ({
  connectionId: 'conn-1',
  sessionKey: 'tab:t1' as const,
  statements: DELETE,
  origin: 'editor' as const,
  ...overrides,
});

async function confirmation(gate: ReturnType<typeof createSafetyGate>, overrides = {}) {
  const result = await gate.check(input(overrides));
  if (!('token' in result)) throw new Error('expected a confirmation');
  return result;
}

describe('summarize', () => {
  it('splits and classifies with offsets in the text', () => {
    expect(summarize('SELECT 1; DROP TABLE t', 'generic')).toMatchObject([
      { index: 0, sql: 'SELECT 1', start: 0, end: 8, classification: { kind: 'read' } },
      {
        index: 1,
        sql: 'DROP TABLE t',
        start: 10,
        end: 22,
        classification: { kind: 'ddl', destructive: true },
      },
    ]);
  });
});

describe('effectiveLevel', () => {
  it('reads the connection, else the environment default, and NOT_FOUND for unknown ids', () => {
    expect(setup().gate.effectiveLevel('conn-1')).toEqual({ level: 'confirmWrites', source: 'connection' });
    const { gate, store } = setup({ safeMode: 'default', environment: 'production' });
    expect(gate.effectiveLevel('conn-1')).toEqual({
      level: store.settings.get()['safety.defaultLevels'].production,
      source: 'environmentDefault',
    });
    expect(() => gate.effectiveLevel('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('check', () => {
  it('allows what the level allows', async () => {
    const { gate } = setup();
    await expect(gate.check(input({ statements: SELECT }))).resolves.toEqual({ allowed: true });
  });

  it('asks for confirmation with everything the dialog needs', async () => {
    const { gate } = setup({ name: 'Orders', environment: 'staging' });
    const result = await confirmation(gate);
    expect(result.token).toMatch(/\S{20,}/);
    expect({ ...result, token: 'T' }).toEqual({
      status: 'needsConfirmation',
      token: 'T',
      level: 'confirmWrites',
      environment: 'staging',
      connectionName: 'Orders',
      statements: DELETE,
      requireTypedName: false,
    } satisfies ConfirmationRequired);
  });

  it('requires the typed name for destructive statements on production with the setting on', async () => {
    const { gate, store } = setup({ environment: 'production', safeMode: 'confirmDestructive' });
    const drop = summarize('DROP TABLE t', 'generic');
    expect((await confirmation(gate, { statements: drop })).requireTypedName).toBe(true);
    store.settings.set('safety.typedConfirmationForProduction', false);
    expect((await confirmation(gate, { statements: drop })).requireTypedName).toBe(false);
  });

  it('allows the confirmed statements once with the token', async () => {
    const { gate } = setup();
    const { token } = await confirmation(gate);
    await expect(gate.check(input({ confirmationToken: token }))).resolves.toEqual({ allowed: true });
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects a token after 5 minutes', async () => {
    const { gate, advance } = setup();
    const { token } = await confirmation(gate);
    advance(5 * 60 * 1000 + 1);
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects a token used for other statements, session, connection or level', async () => {
    const { gate, store } = setup();
    store.connections.save(connectionConfig({ id: 'conn-2', safeMode: 'confirmWrites' }));
    const cases: [string, Record<string, unknown>][] = [
      ['statements', { statements: summarize('DELETE FROM t WHERE id = 2', 'generic') }],
      ['session', { sessionKey: 'tab:t2' }],
      ['connection', { connectionId: 'conn-2' }],
    ];
    for (const [, other] of cases) {
      const { token } = await confirmation(gate);
      await expect(gate.check(input({ ...other, confirmationToken: token }))).rejects.toMatchObject({
        code: 'CONFIRMATION_INVALID',
      });
    }
    const { token } = await confirmation(gate);
    store.connections.save({ ...store.connections.get('conn-1')!, safeMode: 'confirmAll' });
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects writes on a read-only connection, and from the app origin', async () => {
    await expect(setup({ safeMode: 'readOnly' }).gate.check(input())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(setup({ safeMode: 'off' }).gate.check(input({ origin: 'app' }))).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  it('does not accept a token from another gate (a new key per process)', async () => {
    const a = setup();
    const b = createSafetyGate({ store: a.store, now: a.now });
    const { token } = await confirmation(a.gate);
    await expect(b.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });
});

describe('confirmationFor', () => {
  it('returns null when allowed, a confirmation whose token check accepts, or throws READ_ONLY_VIOLATION', async () => {
    const { gate } = setup();
    expect(gate.confirmationFor(input({ statements: SELECT, origin: 'grid' }))).toBeNull();
    const confirm = gate.confirmationFor(input({ origin: 'grid' }));
    expect(confirm).toMatchObject({ status: 'needsConfirmation', level: 'confirmWrites' });
    await expect(gate.check(input({ origin: 'grid', confirmationToken: confirm!.token }))).resolves.toEqual({
      allowed: true,
    });
    expect(() => setup({ safeMode: 'readOnly' }).gate.confirmationFor(input())).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
  });
});

describe('SQLite statements that open or write files (ROB-124)', () => {
  it('are refused at the most permissive level, with or without a token, and by confirmationFor', async () => {
    const { gate } = setup({ engine: 'sqlite', safeMode: 'off' });
    const refused = {
      code: 'UNSUPPORTED',
      message:
        "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
    };
    const attach = input({ statements: summarize("SELECT 1; ATTACH 'x' AS y", 'sqlite') });
    await expect(gate.check(attach)).rejects.toMatchObject(refused);
    await expect(gate.check({ ...attach, confirmationToken: 'T' })).rejects.toMatchObject(refused);
    expect(() => gate.confirmationFor(input({ statements: summarize("VACUUM INTO 'x'", 'sqlite') }))).toThrow(
      expect.objectContaining(refused),
    );
    await expect(gate.check(input({ statements: summarize('VACUUM', 'sqlite') }))).resolves.toEqual({
      allowed: true,
    });
  });
});

describe('origin startup', () => {
  const LEVELS = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'] as const;
  const startup = (sql: string, dialect: Parameters<typeof summarize>[1]) =>
    input({ origin: 'startup', statements: summarize(sql, dialect) });

  it('allows a session setting at every level without asking', async () => {
    for (const safeMode of LEVELS) {
      const { gate } = setup({ safeMode, engine: 'postgres' });
      await expect(gate.check(startup('SET search_path = app', 'postgres'))).resolves.toEqual({
        allowed: true,
      });
      expect(gate.confirmationFor(startup('SET search_path = app', 'postgres'))).toBeNull();
    }
  });

  it('rejects a write, RESET ALL and, on a MySQL connection, SET GLOBAL at every level', async () => {
    for (const safeMode of LEVELS) {
      const pg = setup({ safeMode, engine: 'postgres' }).gate;
      for (const sql of ['INSERT INTO t VALUES (1)', 'RESET ALL'])
        await expect(pg.check(startup(sql, 'postgres'))).rejects.toMatchObject({
          code: 'READ_ONLY_VIOLATION',
        });
      const mysql = setup({ safeMode, engine: 'mysql' }).gate;
      await expect(mysql.check(startup('SET GLOBAL x = 1', 'mysql'))).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    }
  });

  it('judges by the dialectOf dep, else by the engine id, else generic', async () => {
    // SET GLOBAL is a server change only under a MySQL dialect.
    const sql = summarize('SET GLOBAL x = 1', 'generic');
    const run = (deps: { dialectOf?: (c: ConnectionConfig) => 'mysql' | 'generic' }, engine: string) => {
      const store = createMemoryStore();
      store.connections.save(connectionConfig({ engine, safeMode: 'off' }));
      return createSafetyGate({ store, ...deps }).check(input({ origin: 'startup', statements: sql }));
    };
    await expect(run({ dialectOf: () => 'mysql' }, 'fake')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(run({}, 'mariadb')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    await expect(run({}, 'fake')).resolves.toEqual({ allowed: true });
  });

  it('judges a libSQL connection with no driver at hand by the SQLite rules: ATTACH is refused (WP 5.7)', async () => {
    expect(dialectFromEngine({ engine: 'libsql' })).toBe('sqlite');
    const store = createMemoryStore();
    store.connections.save(connectionConfig({ engine: 'libsql', safeMode: 'off' }));
    const gate = createSafetyGate({ store });
    await expect(
      gate.check(input({ origin: 'editor', statements: summarize("ATTACH 'other.db' AS o", 'sqlite') })),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it("engineDialect: the engine's driver's dialect, else the engine id's, else generic", () => {
    const fake = createFakeDriver({ engine: 'fake' });
    const drivers = createDriverRegistry([
      {
        ...fake.descriptor,
        createDialect: (server) => ({ ...fake.descriptor.createDialect(server), sqlToolsDialect: 'mysql' }),
      },
    ]);
    expect(engineDialect(drivers, 'fake')).toBe('mysql');
    expect(engineDialect(drivers, 'mariadb')).toBe('mariadb');
    expect(engineDialect(drivers, 'oracle')).toBe('generic');
    // WP 5.4: DuckDB's dialect even before its driver is registered.
    expect(engineDialect(drivers, 'duckdb')).toBe('duckdb');
    // WP 5.3: SQL Server's too.
    expect(engineDialect(drivers, 'sqlserver')).toBe('sqlserver');
  });
});

// WP 5.6 PR 2 (PGC-5): CockroachDB's SQL is in the postgres rules, so a PostgreSQL connection that reaches CockroachDB
// is guarded as a CockroachDB one is; Redshift's batches are read both ways.
describe('CockroachDB and Redshift SQL', () => {
  const HIDDEN_WRITES = [
    'SELECT * FROM [DELETE FROM t RETURNING id]',
    'SELECT * FROM [(DELETE FROM t RETURNING id)]',
    "SELECT b'x\\'', id FROM [DELETE FROM t RETURNING id] --'",
    'WITH x AS (UPSERT INTO t VALUES (1) RETURNING id) SELECT 1',
    "WITH x AS (BACKUP INTO 's3://b' AS OF SYSTEM TIME '-10s') SELECT 1",
    'SELECT crdb_internal.reset_sql_stats()',
    'SELECT "crdb_internal" /* x */ . reset_sql_stats()',
    'SET search_path = crdb_internal',
    'SET search_path = crdb_internal; SELECT reset_sql_stats()',
    'SET CLUSTER SETTING sql.defaults.default_int_size = 4',
    'EXPLAIN ANALYZE UPSERT INTO t VALUES (1)',
    "EXPLAIN ANALYZE EXPORT INTO CSV 'nodelocal://1/x' FROM SELECT 1",
    "SHOW BACKUPS IN 's3://b'",
  ];
  const check = (
    safeMode: 'readOnly' | 'confirmDestructive' | 'confirmWrites',
    engine: string,
    sql: string,
  ) =>
    setup({ safeMode, engine }).gate.check(
      input({ statements: summarize(sql, engine as Parameters<typeof summarize>[1]) }),
    );

  for (const engine of ['cockroachdb', 'postgres']) {
    it(`refuses every write hidden in a read on a read-only ${engine} connection`, async () => {
      for (const sql of HIDDEN_WRITES)
        await expect(check('readOnly', engine, sql), sql).rejects.toMatchObject({
          code: 'READ_ONLY_VIOLATION',
        });
    });

    it(`asks before a DELETE without WHERE inside a statement source at confirmDestructive (${engine})`, async () => {
      const result = await check('confirmDestructive', engine, 'SELECT * FROM [DELETE FROM t RETURNING id]');
      expect(result).toMatchObject({
        status: 'needsConfirmation',
        statements: [
          { classification: { kind: 'write', destructive: true, reasons: ['missingWhere', 'deleteAll'] } },
        ],
      });
    });
  }

  it('asks before an UNLOAD at confirmWrites, and refuses it on a read-only Redshift connection', async () => {
    const unload = "UNLOAD ('select 1') TO 's3://b/p' IAM_ROLE 'arn:x'";
    await expect(check('confirmWrites', 'redshift', unload)).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
    await expect(check('readOnly', 'redshift', unload)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    // CLEANPATH deletes S3 objects: destructive.
    await expect(check('confirmDestructive', 'redshift', `${unload} CLEANPATH`)).resolves.toMatchObject({
      statements: [{ classification: { destructive: true, reasons: ['unknownStatement', 'dataLoss'] } }],
    });
  });

  it('asks before a Redshift batch its readings split differently, naming ambiguousSql', async () => {
    const result = await check('confirmDestructive', 'redshift', "SELECT 'a\\' || '; DELETE FROM t; --'");
    expect(result).toMatchObject({
      status: 'needsConfirmation',
      statements: [
        { sql: "SELECT 'a\\' || '", classification: { kind: 'unknown', destructive: true } },
        { sql: 'DELETE FROM t', classification: { kind: 'write', destructive: true } },
      ],
    });
    if (!('statements' in result)) throw new Error('expected a confirmation');
    expect(result.statements[0]?.classification.reasons).toContain('ambiguousSql');
    await expect(check('readOnly', 'redshift', "SELECT '\\'; DELETE FROM t; --'")).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });
});

// WP 5.17 plan §3.5: origin ai. The gate adds reachesOutside to a statement that calls a function that reaches files,
// the network or SQL in a string, or that the tokenizer can't read plainly; it makes the statement destructive.
describe('origin ai', () => {
  type Level = 'off' | 'readOnly' | 'confirmDestructive' | 'confirmWrites';
  const check = (safeMode: Level, engine: string, sql: string, origin: 'ai' | 'editor' = 'ai') =>
    setup({ safeMode, engine }).gate.check(
      input({ origin, statements: summarize(sql, engine as Parameters<typeof summarize>[1]) }),
    );
  const outside = { kind: 'read', destructive: true, reasons: ['reachesOutside'] };
  const PG_READ_FILE = "SELECT pg_read_file('/etc/passwd')";
  const HTTP_POST = "SELECT http_post('https://example.com', 'x', 'text/plain')";

  it('SELECT pg_read_file(…) and SELECT http_post(…) classify as reads, which is why readOnly alone would run them', () => {
    for (const sql of [PG_READ_FILE, HTTP_POST])
      expect(summarize(sql, 'postgres')[0]?.classification, sql).toMatchObject({
        kind: 'read',
        destructive: false,
      });
  });

  it('ai: a read that calls pg_read_file gets reachesOutside and asks at level off', async () => {
    await expect(check('off', 'postgres', PG_READ_FILE)).resolves.toMatchObject({
      status: 'needsConfirmation',
      statements: [{ sql: PG_READ_FILE, classification: outside }],
    });
  });

  it('ai: a U&"…" name, UESCAPE, or a backslash in a MySQL string gets reachesOutside', async () => {
    for (const [engine, sql] of [
      ['postgres', 'SELECT U&"\\0070g_read_file"(\'/etc/passwd\')'],
      ['postgres', "SELECT U&\"!0070g_read_file\" UESCAPE '!' ('/etc/passwd')"],
      ['mysql', "SELECT 'C:\\\\temp' AS path"],
      ['mariadb', "SELECT 'C:\\\\temp' AS path"],
    ] as const)
      await expect(check('confirmDestructive', engine, sql), `${engine}: ${sql}`).resolves.toMatchObject({
        status: 'needsConfirmation',
        statements: [
          {
            classification: {
              destructive: true,
              reasons: expect.arrayContaining(['reachesOutside']) as string[],
            },
          },
        ],
      });
  });

  it('ai: at readOnly, a read that calls http_post or pg_read_file asks', async () => {
    for (const sql of [PG_READ_FILE, HTTP_POST])
      await expect(check('readOnly', 'postgres', sql), sql).resolves.toMatchObject({
        status: 'needsConfirmation',
        level: 'readOnly',
        statements: [{ classification: outside }],
      });
  });

  it('editor: the same reads get no reachesOutside', async () => {
    for (const level of ['off', 'confirmDestructive', 'readOnly'] as const)
      for (const sql of [PG_READ_FILE, HTTP_POST, "SELECT 'C:\\\\temp' AS path"])
        await expect(check(level, 'postgres', sql, 'editor'), `${level}: ${sql}`).resolves.toEqual({
          allowed: true,
        });
  });

  it('ai: a plain read follows the level, and the confirmation redeems once', async () => {
    await expect(check('off', 'postgres', 'SELECT * FROM orders')).resolves.toEqual({ allowed: true });
    const { gate } = setup({ safeMode: 'off', engine: 'postgres' });
    const statements = summarize(PG_READ_FILE, 'postgres');
    const asked = await gate.check(input({ origin: 'ai', statements }));
    if (!('token' in asked)) throw new Error('expected a confirmation');
    const confirmed = input({ origin: 'ai', statements, confirmationToken: asked.token });
    await expect(gate.check(confirmed)).resolves.toEqual({ allowed: true });
    await expect(gate.check(confirmed)).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('ai: on production, a read that reaches outside needs the typed name', async () => {
    const { gate } = setup({ safeMode: 'confirmWrites', engine: 'postgres', environment: 'production' });
    await expect(
      gate.check(input({ origin: 'ai', statements: summarize(PG_READ_FILE, 'postgres') })),
    ).resolves.toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
  });

  it('ai: a write asks at level off', async () => {
    await expect(check('off', 'postgres', 'UPDATE t SET a = 1 WHERE id = 1')).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
  });
});

// WP 5.9: a caller's floor (EXPLAIN ANALYZE on a protected connection always asks).
describe('atLeast', () => {
  it('atLeast confirm asks for a read at confirmWrites, and at off', async () => {
    for (const safeMode of ['confirmWrites', 'off'] as const) {
      const { gate } = setup({ safeMode });
      await expect(gate.check(input({ statements: SELECT }))).resolves.toEqual({ allowed: true });
      const asked = await confirmation(gate, { statements: SELECT, atLeast: 'confirm' });
      expect(asked).toMatchObject({
        status: 'needsConfirmation',
        statements: SELECT,
        requireTypedName: false,
      });
      await expect(
        gate.check(input({ statements: SELECT, atLeast: 'confirm', confirmationToken: asked.token })),
      ).resolves.toEqual({ allowed: true });
      expect(gate.confirmationFor(input({ statements: SELECT }))).toBeNull();
      expect(gate.confirmationFor(input({ statements: SELECT, atLeast: 'confirm' }))).toMatchObject({
        status: 'needsConfirmation',
      });
    }
  });

  it('atLeast never loosens readOnly', async () => {
    const { gate } = setup({ safeMode: 'readOnly' });
    await expect(gate.check(input({ atLeast: 'confirm' }))).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(() => gate.confirmationFor(input({ atLeast: 'confirm' }))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    // A read stays allowed on readOnly; atLeast still asks for it.
    await expect(confirmation(gate, { statements: SELECT, atLeast: 'confirm' })).resolves.toMatchObject({
      level: 'readOnly',
    });
  });

  it('atLeast is a no-op when the level already confirms', async () => {
    const { gate } = setup();
    const plain = await confirmation(gate);
    const raised = await confirmation(gate, { atLeast: 'confirm' });
    expect({ ...raised, token: '' }).toEqual({ ...plain, token: '' });
    await expect(gate.check(input({ atLeast: 'confirm', confirmationToken: plain.token }))).resolves.toEqual({
      allowed: true,
    });
    await expect(gate.check(input({ confirmationToken: raised.token }))).resolves.toEqual({ allowed: true });
  });
});
