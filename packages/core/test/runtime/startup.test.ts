import { suiteError, type ConnectionConfig, type ConsoleEntry, type SafeModeLevel } from '@suite/contracts';
import {
  createFakeDriver,
  type DriverDescriptor,
  type ExecuteOptions,
  type ExecuteResult,
  type ServerInfo,
} from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { STARTUP_SQL_MAX_STATEMENTS, type SqlDialect } from '@suite/sql-tools';
import { describe, expect, it, vi } from 'vitest';

import { createConnectionManager } from '#core/runtime/connection-manager';
import { runtimeInternals } from '#core/runtime/internals';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate, engineDialect, summarize } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { STARTUP_MAX_ROWS, startupRule } from '#core/runtime/startup';
import { createDriverRegistry } from '#core/server/drivers';
import type { SafetyGate } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  savedGrants,
  windowA,
} from './fakes';

// Startup SQL (database 1.x §7.1, §7.3, CONN-11): every new driver session runs the connection's startup statements
// through the safety gate, logged with origin `startup`, then read-only again at level readOnly, then the window's
// database and schema.

const HINT = "Edit the connection's startup SQL";
const LEVELS: SafeModeLevel[] = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
const noop = { onColumns: () => undefined, onRows: () => Promise.resolve(), batchSize: 10 };
const run = () => ({ ...noop, origin: 'editor' as const, signal: new AbortController().signal });
/** A write the FakeDriver understands. */
const createSchema = (name: string): string =>
  `CREATE SCHEMA ${name}\n-- fake:${JSON.stringify({ op: 'createSchema', name })}`;

const none = (command: string): ExecuteResult => ({
  returnedRows: false,
  rowsAffected: null,
  command,
  lastInsertId: null,
});

/**
 * What the FakeDriver doesn't know: SET (other than SET TIME ZONE) and PRAGMA succeed, `generate_series(1, n)`
 * streams n rows, and `boom()` fails with a plain Error whose text must never surface. Null: the fake runs it.
 */
function answer(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> | null {
  if (/^PRAGMA\s/i.test(sql) || (/^SET\s/i.test(sql) && !/^SET\s+TIME\s+ZONE\s/i.test(sql)))
    return Promise.resolve(none(/^PRAGMA/i.test(sql) ? 'PRAGMA' : 'SET'));
  if (/boom\(\)/.test(sql)) return Promise.reject(new Error('driver internals password=hunter2'));
  const series = /generate_series\(1, (\d+)\)/.exec(sql);
  if (!series) return null;
  return (async () => {
    const total = Number(series[1]);
    opts.onColumns([{ name: 'n', typeName: 'int4', kind: 'number', nullable: null, source: null }]);
    for (let at = 0; at < total; at += opts.batchSize) {
      if (opts.signal.aborted) throw suiteError('CANCELLED', 'canceling statement due to user request');
      await opts.onRows(Array.from({ length: Math.min(opts.batchSize, total - at) }, (_, i) => [at + i + 1]));
    }
    return { ...none('SELECT'), returnedRows: true };
  })();
}

interface SetupOptions {
  config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
  /** The driver's engine id (default 'fake') and SQL dialect (default 'postgres'). */
  engine?: string;
  dialect?: SqlDialect;
  connectTimeoutSeconds?: number;
  /** Replaces the safety gate's verdicts (fail-closed tests). */
  check?: SafetyGate['check'];
}

function setup(options: SetupOptions = {}) {
  const engine = options.engine ?? 'fake';
  const fake = createFakeDriver({ engine, databases: ['postgres'] });
  /** Each driver session the descriptor opened, with the statements it was sent, in order. */
  const sessions: { sql: string[] }[] = [];
  const descriptor: DriverDescriptor = {
    ...fake.descriptor,
    createDialect: (server) => {
      const dialect = fake.descriptor.createDialect(server);
      const mode = (server as { sqlMode?: string } | null)?.sqlMode;
      return {
        ...dialect,
        sqlToolsDialect: options.dialect ?? 'postgres',
        // The session's mode, once `SET sql_mode` set one, leads every literal: the dialect the session reads.
        ...(mode === undefined ? {} : { literal: (value) => `${mode}:${dialect.literal(value)}` }),
      };
    },
    async connect(params, signal) {
      const driver = await fake.descriptor.connect(params, signal);
      const sent: string[] = [];
      sessions.push({ sql: sent });
      const execute = driver.execute.bind(driver);
      driver.execute = (sql, opts) => {
        sent.push(sql);
        // As the MySQL driver does (ROB-96): a statement that sets sql_mode makes the session read its facts again.
        const mode = /^SET sql_mode = '(\w*)'$/.exec(sql)?.[1];
        if (mode !== undefined)
          Object.assign(driver, { server: { ...driver.server, sqlMode: mode } as ServerInfo });
        return answer(sql, opts) ?? execute(sql, opts);
      };
      return driver;
    },
  };
  const store = createMemoryStore();
  if (options.connectTimeoutSeconds)
    store.settings.set('connections.connectTimeoutSeconds', options.connectTimeoutSeconds);
  store.connections.save(connectionConfig({ engine, ...options.config }));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:pw', backend: 'keychain' });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const { main } = fakeMain();
  const drivers = createDriverRegistry([descriptor]);
  // As runtime/index.ts wires it: the dialect of the connection's driver.
  const safety = createSafetyGate({
    store,
    dialectOf: (config) => engineDialect(drivers, config.engine),
  });
  if (options.check) safety.check = options.check;
  const checks = vi.spyOn(safety, 'check');
  const manager = createConnectionManager({
    store,
    secrets: createSecretBroker({ store, main, prompts, logger, drivers }),
    drivers,
    events,
    logger,
    prompts,
    ssh: fakeSsh(),
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'App',
    main,
    safety,
    savedGrants: savedGrants(store),
    readFile: () => Promise.reject(new Error('no files')),
  });
  const entries = (key?: string) =>
    events
      .of('console.entry')
      .map((e) => e.payload as ConsoleEntry)
      .filter((e) => key === undefined || e.sessionKey === key);
  const logged = (key: string) => entries(key).map((e) => [e.origin, e.sql]);
  const states = () => events.of('connection.state').map((e) => (e.payload as { state: string }).state);
  const editStartup = (startupSql: string | null): void => {
    const config = store.connections.get('conn-1');
    if (!config) throw new Error('no config');
    store.connections.save({ ...config, startupSql });
  };
  return { fake, store, events, manager, sessions, entries, logged, states, editStartup, logger, checks };
}

const STARTUP = "SET TIME ZONE 'UTC'; SELECT 1 AS a";
const STARTUP_LOGGED = [
  ['startup', "SET TIME ZONE 'UTC'"],
  ['startup', 'SELECT 1 AS a'],
];

describe('startup SQL: every new session (CONN-11)', () => {
  it('runs on meta, browse, tab: and job: sessions, logged with origin startup before their first statement', async () => {
    const env = setup({ config: { startupSql: STARTUP } });
    await env.manager.open('conn-1', windowA);
    for (const key of ['browse', 'tab:x', 'job:y'] as const) {
      const session = await env.manager.session('conn-1', key);
      await session.execute('SELECT 2 AS b', run());
    }
    expect(env.logged('meta')).toEqual(STARTUP_LOGGED);
    for (const key of ['browse', 'tab:x', 'job:y'])
      expect(env.logged(key)).toEqual([...STARTUP_LOGGED, ['editor', 'SELECT 2 AS b']]);
    // One meta and three more driver sessions, each sent the startup statements first.
    expect(env.sessions.map((s) => s.sql.slice(0, 2))).toEqual(
      Array.from({ length: 4 }, () => ["SET TIME ZONE 'UTC'", 'SELECT 1 AS a']),
    );
    // The gate saw each statement on its own, for the session it opens.
    expect(
      env.checks.mock.calls.map(([input]) => [
        input.sessionKey,
        input.origin,
        input.statements.map((s) => s.sql),
      ]),
    ).toEqual(
      ['meta', 'browse', 'tab:x', 'job:y'].flatMap((key) => [
        [key, 'startup', ["SET TIME ZONE 'UTC'"]],
        [key, 'startup', ['SELECT 1 AS a']],
      ]),
    );
    expect(env.entries('tab:x')[1]).toMatchObject({
      connectionId: 'conn-1',
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      error: null,
    });
  });

  it('runs again when a dropped session reconnects transparently', async () => {
    const env = setup({ config: { startupSql: STARTUP } });
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:x');
    await tab.execute('SELECT 2 AS b', run());
    env.fake.server.dropAllSessions();
    await tab.execute('SELECT 3 AS c', run());
    const meta = await env.manager.session('conn-1', 'meta');
    await meta.execute('SELECT 4 AS d', run());
    expect(env.logged('tab:x')).toEqual([
      ...STARTUP_LOGGED,
      ['editor', 'SELECT 2 AS b'],
      ...STARTUP_LOGGED,
      ['editor', 'SELECT 3 AS c'],
    ]);
    expect(env.logged('meta')).toEqual([...STARTUP_LOGGED, ...STARTUP_LOGGED, ['editor', 'SELECT 4 AS d']]);
  });

  it('runs nothing for an empty or blank startup SQL', async () => {
    for (const startupSql of [null, '', '  \n\t ', '-- only a comment\n']) {
      const env = setup({ config: { startupSql } });
      await env.manager.open('conn-1', windowA);
      const tab = await env.manager.session('conn-1', 'tab:x');
      await tab.execute('SELECT 2 AS b', run());
      expect(env.entries().map((e) => e.sql)).toEqual(['SELECT 2 AS b']);
      expect(env.sessions.map((s) => s.sql)).toEqual([[], ['SELECT 2 AS b']]);
    }
  });

  it('reaches only the sessions opened after the startup SQL was edited', async () => {
    const env = setup({ config: { startupSql: "SET TIME ZONE 'UTC'" } });
    await env.manager.open('conn-1', windowA);
    const a = await env.manager.session('conn-1', 'tab:a');
    env.editStartup('SET search_path TO public');
    await a.execute('SELECT 2 AS b', run());
    const b = await env.manager.session('conn-1', 'tab:b');
    await b.execute('SELECT 2 AS b', run());
    expect(env.logged('meta')).toEqual([['startup', "SET TIME ZONE 'UTC'"]]);
    expect(env.logged('tab:a')).toEqual([
      ['startup', "SET TIME ZONE 'UTC'"],
      ['editor', 'SELECT 2 AS b'],
    ]);
    expect(env.logged('tab:b')).toEqual([
      ['startup', 'SET search_path TO public'],
      ['editor', 'SELECT 2 AS b'],
    ]);
  });

  it("applies the window's chosen schema after the startup SQL, so the user's choice wins", async () => {
    const env = setup({ config: { startupSql: 'SET search_path TO public' } });
    await env.manager.open('conn-1', windowA);
    const meta = await env.manager.session('conn-1', 'meta');
    await meta.execute(createSchema('staging'), run());
    runtimeInternals({ connections: env.manager })
      .connections.ready('conn-1')
      .select('tab:x', 'postgres', 'staging');
    const tab = await env.manager.session('conn-1', 'tab:x');
    expect(env.logged('tab:x')).toEqual([
      ['startup', 'SET search_path TO public'],
      ['app', '-- Set schema staging'],
    ]);
    expect(tab.state().schema).toBe('staging');
  });
});

describe("startup SQL: the session's dialect (ROB-96)", () => {
  /** The mode a dialect writes literals for, as the fake descriptor above tags them. */
  const modeOf = (dialect: { literal(value: string): string }): string =>
    dialect.literal('x').split(':')[0] ?? '';

  it("is read after the startup SQL: the connection's from meta, each session's from itself", async () => {
    const env = setup({ config: { startupSql: "SET sql_mode = 'one'" } });
    await env.manager.open('conn-1', windowA);
    expect(modeOf(env.manager.dialect('conn-1'))).toBe('one');
    env.editStartup("SET sql_mode = 'two'");
    const browse = await env.manager.session('conn-1', 'browse');
    expect(modeOf(browse.dialect())).toBe('two');
    // Meta was opened before the change: it, and so the connection, still read the old mode.
    expect(modeOf((await env.manager.session('conn-1', 'meta')).dialect())).toBe('one');
    expect(modeOf(env.manager.dialect('conn-1'))).toBe('one');
  });

  it("follows a statement that changes the session's mode, and a reconnect", async () => {
    const env = setup({ config: { startupSql: "SET sql_mode = 'one'" } });
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:x');
    await tab.execute("SET sql_mode = 'mine'", run());
    expect(modeOf(tab.dialect())).toBe('mine');
    expect(modeOf(env.manager.dialect('conn-1'))).toBe('one');

    env.editStartup("SET sql_mode = 'two'");
    env.fake.server.dropAllSessions();
    await tab.execute('SELECT 1 AS a', run());
    expect(modeOf(tab.dialect())).toBe('two');
    const meta = await env.manager.session('conn-1', 'meta');
    await meta.execute('SELECT 1 AS a', run());
    expect(modeOf(env.manager.dialect('conn-1'))).toBe('two');
  });
});

describe('startup SQL: read-only again afterwards', () => {
  it('re-applies read-only after the startup statements on a readOnly postgres connection', async () => {
    const env = setup({
      engine: 'postgres',
      config: { safeMode: 'readOnly', startupSql: 'SET search_path TO public' },
    });
    await env.manager.open('conn-1', windowA);
    await env.manager.session('conn-1', 'tab:x');
    for (const key of ['meta', 'tab:x'])
      expect(env.logged(key)).toEqual([
        ['startup', 'SET search_path TO public'],
        ['app', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY'],
      ]);
    expect(env.sessions[1]?.sql).toEqual([
      'SET search_path TO public',
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
    ]);
  });

  it('re-applies read-only after each startup statement, so none runs after one that lifted it', async () => {
    // A statement the classifier misses (a quoted read-only setting, a function that sets it) can't lift its own
    // transaction's read-only, so re-applying before the next statement keeps every one of them read-only.
    for (const [engine, dialect, readOnly] of [
      ['postgres', 'postgres', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY'],
      ['mysql', 'mysql', 'SET SESSION TRANSACTION READ ONLY'],
      ['sqlite', 'sqlite', 'PRAGMA query_only = ON'],
    ] as const) {
      const env = setup({
        engine,
        dialect,
        config: { safeMode: 'readOnly', startupSql: 'SET a = 1; SELECT 1 AS a; SET b = 2' },
      });
      await env.manager.open('conn-1', windowA);
      expect(env.sessions[0]?.sql).toEqual([
        'SET a = 1',
        readOnly,
        'SELECT 1 AS a',
        readOnly,
        'SET b = 2',
        readOnly,
      ]);
      expect(env.logged('meta')).toEqual([
        ['startup', 'SET a = 1'],
        ['app', readOnly],
        ['startup', 'SELECT 1 AS a'],
        ['app', readOnly],
        ['startup', 'SET b = 2'],
        ['app', readOnly],
      ]);
    }
  });

  it('re-applies query_only after the startup statements on a readOnly SQLite connection', async () => {
    const env = setup({
      engine: 'sqlite',
      dialect: 'sqlite',
      config: { safeMode: 'readOnly', startupSql: 'PRAGMA foreign_keys = ON' },
    });
    await env.manager.open('conn-1', windowA);
    expect(env.sessions[0]?.sql).toEqual(['PRAGMA foreign_keys = ON', 'PRAGMA query_only = ON']);
    expect(env.logged('meta')).toEqual([
      ['startup', 'PRAGMA foreign_keys = ON'],
      ['app', 'PRAGMA query_only = ON'],
    ]);
  });

  it('sends no read-only statement to a connection that may write', async () => {
    const env = setup({
      engine: 'postgres',
      config: { safeMode: 'off', startupSql: 'SET search_path TO public' },
    });
    await env.manager.open('conn-1', windowA);
    expect(env.sessions[0]?.sql).toEqual(['SET search_path TO public']);
  });
});

describe('startup SQL: failures', () => {
  it('refuses a statement the startup rule rejects, at every level, before running any', async () => {
    for (const safeMode of LEVELS) {
      const env = setup({
        config: { safeMode, startupSql: "SET TIME ZONE 'UTC'; SELECT 1 AS a; INSERT INTO t VALUES (1)" },
      });
      await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
        message: 'Startup SQL, statement 3: Startup SQL may only change session settings or read',
        hint: HINT,
      });
      expect(env.sessions.map((s) => s.sql)).toEqual([[]]);
      expect(env.entries()).toEqual([]);
      expect(env.states().at(-1)).toBe('error');
      expect(env.fake.server.openSessions()).toBe(0);
    }
  });

  it('refuses MySQL SET GLOBAL, which changes the server, at every level', async () => {
    for (const safeMode of LEVELS) {
      const env = setup({
        engine: 'mysql',
        dialect: 'mysql',
        config: { safeMode, startupSql: "SET SESSION sql_mode = 'ANSI'; SET GLOBAL max_connections = 10" },
      });
      await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
        message: expect.stringMatching(/^Startup SQL, statement 2: /) as string,
      });
      expect(env.sessions.map((s) => s.sql)).toEqual([[]]);
    }
  });

  it('refuses more statements than the startup rule allows, running none', async () => {
    const startupSql = Array.from(
      { length: STARTUP_SQL_MAX_STATEMENTS + 1 },
      () => "SET TIME ZONE 'UTC'",
    ).join(';\n');
    const env = setup({ config: { startupSql } });
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: `Startup SQL may have at most ${STARTUP_SQL_MAX_STATEMENTS} statements`,
      hint: HINT,
    });
    expect(env.sessions.map((s) => s.sql)).toEqual([[]]);
  });

  it('counts the statements inside a SQL Server batch against the limit, running none', async () => {
    const startupSql = 'SET NOCOUNT ON\n'.repeat(STARTUP_SQL_MAX_STATEMENTS + 1);
    const env = setup({ dialect: 'sqlserver', config: { startupSql } });
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: `Startup SQL may have at most ${STARTUP_SQL_MAX_STATEMENTS} statements`,
    });
    expect(env.sessions.map((s) => s.sql)).toEqual([[]]);
  });

  it('fails closed when the gate answers anything but allowed', async () => {
    const env = setup({
      config: { startupSql: "SET TIME ZONE 'UTC'" },
      check: (input) =>
        Promise.resolve({
          status: 'needsConfirmation',
          token: 't',
          level: 'confirmAll',
          environment: 'development',
          connectionName: 'Fake',
          statements: input.statements,
          requireTypedName: false,
        }),
    });
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      message: 'Startup SQL, statement 1: Startup SQL may only change session settings or read',
    });
    expect(env.sessions.map((s) => s.sql)).toEqual([[]]);
    expect(env.fake.server.openSessions()).toBe(0);
  });

  it("fails only that session's open at a database error in statement 2, and closes its driver", async () => {
    const env = setup({ config: { startupSql: "SET TIME ZONE 'UTC'; SELECT 2 AS b" } });
    let failing = false;
    env.fake.server.failures.execute = (sql) =>
      failing && sql === 'SELECT 2 AS b'
        ? {
            code: 'QUERY_ERROR',
            message: 'permission denied for function b',
            engineCode: '42501',
            retryable: false,
          }
        : null;
    await env.manager.open('conn-1', windowA);
    failing = true;
    await expect(env.manager.session('conn-1', 'tab:x')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: 'Startup SQL, statement 2: permission denied for function b',
      hint: HINT,
      engineCode: '42501',
    });
    expect(env.fake.server.openSessions()).toBe(1);
    expect(env.entries('tab:x')).toMatchObject([
      { origin: 'startup', sql: "SET TIME ZONE 'UTC'", status: 'ok' },
      { origin: 'startup', sql: 'SELECT 2 AS b', status: 'error', error: 'permission denied for function b' },
    ]);
    // The connection stays open, and the next session opens once the statement works.
    expect(env.states().at(-1)).toBe('ready');
    failing = false;
    await expect(env.manager.session('conn-1', 'tab:x')).resolves.toBeDefined();
  });

  it('closes the driver session when reading the startup SQL throws', async () => {
    const env = setup({ config: { startupSql: STARTUP } });
    await env.manager.open('conn-1', windowA);
    const opened = env.sessions.length;
    const get = env.store.connections.get.bind(env.store.connections);
    // The opener reads the startup SQL right after its driver connected.
    vi.spyOn(env.store.connections, 'get').mockImplementation((id) => {
      if (env.sessions.length > opened) throw new Error('store closed');
      return get(id);
    });
    await expect(env.manager.session('conn-1', 'tab:x')).rejects.toBeDefined();
    expect(env.sessions.length).toBeGreaterThan(opened);
    expect(env.fake.server.openSessions()).toBe(1);
  });

  it('fails the whole opening when the meta session fails its startup SQL', async () => {
    const env = setup({ config: { startupSql: "SET TIME ZONE 'UTC'; SELECT 2 AS b" } });
    env.fake.server.failures.execute = (sql) =>
      sql === 'SELECT 2 AS b'
        ? { code: 'QUERY_ERROR', message: 'permission denied', retryable: false }
        : null;
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: 'Startup SQL, statement 2: permission denied',
      hint: HINT,
    });
    expect(env.states().at(-1)).toBe('error');
    expect(env.events.of('connection.state').at(-1)?.payload).toMatchObject({
      error: { code: 'QUERY_ERROR', message: 'Startup SQL, statement 2: permission denied' },
    });
    expect(env.fake.server.openSessions()).toBe(0);
  });

  it(`fails a statement that returns more than ${STARTUP_MAX_ROWS} rows; ${STARTUP_MAX_ROWS} pass`, async () => {
    const tooMany = setup({ config: { startupSql: `SELECT generate_series(1, ${STARTUP_MAX_ROWS + 1})` } });
    await expect(tooMany.manager.open('conn-1', windowA)).rejects.toMatchObject({
      message: "Startup SQL, statement 1: Startup statements mustn't return large results",
      hint: HINT,
    });
    expect(tooMany.entries('meta')).toMatchObject([{ status: 'error' }]);
    const enough = setup({ config: { startupSql: `SELECT generate_series(1, ${STARTUP_MAX_ROWS})` } });
    await enough.manager.open('conn-1', windowA);
    expect(enough.entries('meta')).toMatchObject([
      { origin: 'startup', status: 'ok', rowCount: STARTUP_MAX_ROWS },
    ]);
  });

  it('stops a statement after connections.connectTimeoutSeconds with TIMEOUT', async () => {
    const env = setup({ connectTimeoutSeconds: 1, config: { startupSql: 'SELECT fake_sleep(5)' } });
    const at = Date.now();
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: 'Startup SQL, statement 1: The statement ran longer than 1 s',
      hint: HINT,
    });
    expect(Date.now() - at).toBeGreaterThanOrEqual(900);
    expect(Date.now() - at).toBeLessThan(3000);
    expect(env.entries('meta')).toMatchObject([{ status: 'error' }]);
  });

  it("never repeats a driver error that isn't a SuiteError", async () => {
    const env = setup({ config: { startupSql: 'SELECT boom()' } });
    const failure: unknown = await env.manager.open('conn-1', windowA).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: 'INTERNAL',
      message: 'Startup SQL, statement 1: The database driver failed unexpectedly',
    });
    expect(JSON.stringify([failure, env.events.sent, env.logger.lines])).not.toContain('hunter2');
  });
});

describe('startup SQL: the rule for a draft (Test connection)', () => {
  it('refuses a MySQL or MariaDB character set that breaks the escaping of quotes, in words', () => {
    for (const dialect of ['mysql', 'mariadb'] as const)
      for (const statement of summarize('SET NAMES gbk', dialect))
        expect(() => startupRule(dialect)(statement)).toThrow(
          expect.objectContaining({
            code: 'READ_ONLY_VIOLATION',
            message:
              "Startup SQL can't set a character set that breaks the escaping of quotes (big5, cp932, gb18030, gbk or sjis), or one it can't read as a name",
          }),
        );
  });
});
