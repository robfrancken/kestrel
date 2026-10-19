import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue, ConnectionConfig, ConsoleEntry, EngineId } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger, type InternalSessionKey } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { readOnlyStatements } from '#core/runtime/session-read-only';
import { createDriverRegistry } from '#core/server/drivers';
import type { AppStore } from '#core/store/types';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { liveDatabase, server } from './live';

// Startup SQL against real servers (database 1.x §7.6 "Integration", CONN-11): it runs on every session the runtime
// opens (meta, browse, a tab's and a job's), and again when one reconnects after the server ended it. At level
// readOnly it can't turn read-only off: every escape fails the open before any statement runs, and harmless startup
// SQL leaves the session read-only. The writes go straight to the session, past the safety gate, so only the
// database itself can refuse them.

const KEYS: InternalSessionKey[] = ['meta', 'browse', 'tab:t1', 'job:j1'];

const opts = (rows: CellValue[][] = []) => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: (batch: CellValue[][]) => {
    rows.push(...batch);
    return Promise.resolve();
  },
});

async function scalar(session: RuntimeSession, sql: string): Promise<CellValue> {
  const rows: CellValue[][] = [];
  await session.execute(sql, opts(rows));
  return rows[0]?.[0] ?? null;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** What a test needs of a runtime with an open connection `id`. */
interface Live {
  internals: ReturnType<typeof runtimeInternals>;
  runtime: ReturnType<typeof createRuntime>;
  store: AppStore;
  events: ReturnType<typeof recordingEvents>;
}

/** Closes connection `id`, saves `changes` to it and opens it again: the open's promise. */
async function reopen(live: Live, id: string, changes: Partial<ConnectionConfig>) {
  await live.runtime.connections.close(id, windowA).catch(() => undefined);
  const config = live.store.connections.get(id);
  if (!config) throw new Error(`no connection ${id}`);
  live.store.connections.save({ ...config, ...changes });
  return live.runtime.connections.open(id, windowA);
}

/** The console entries of `key`'s sessions, as [origin, sql]. */
const logged = (live: Live, key: InternalSessionKey): [string, string][] =>
  live.events
    .of('console.entry')
    .map((e) => e.payload as ConsoleEntry)
    .filter((e) => e.sessionKey === key)
    .map((e) => [e.origin, e.sql]);

/** How many startup statements ran on `key`'s sessions. */
const startupRuns = (live: Live, key: InternalSessionKey): number =>
  logged(live, key).filter(([origin]) => origin === 'startup').length;

/** Per engine: startup SQL setting two session values, how to read each back, and the read-only escapes. */
interface Probe {
  startupSql: string;
  reads: [sql: string, value: CellValue][];
  /** Ends the session with this backend id from another connection. */
  kill?: (backendId: string) => string;
  escapes: string[];
  /** Reads the session's read-only flag; its values while read-only. */
  readOnlyFlag: [sql: string, on: CellValue[]];
  /** The engine's own code for a write refused in a read-only session, as the driver passes it on. */
  readOnlyEngineCode: string;
}

const PROBES: Partial<Record<EngineId, Probe>> = {
  postgres: {
    startupSql: "SET search_path = startup_probe, public; SET application_name = 'startup-probe'",
    reads: [
      ['SHOW search_path', 'startup_probe, public'],
      ['SHOW application_name', 'startup-probe'],
    ],
    kill: (backendId) => `SELECT pg_terminate_backend(${backendId})`,
    escapes: [
      'SET default_transaction_read_only = off',
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
      'RESET ALL',
      "SELECT set_config('default_transaction_read_only', 'off', false)",
    ],
    readOnlyFlag: ['SHOW transaction_read_only', ['on']],
    readOnlyEngineCode: '25006', // read_only_sql_transaction
  },
  mysql: {
    startupSql: "SET SESSION sql_mode = 'STRICT_ALL_TABLES'; SET @@session.time_zone = '+01:00'",
    reads: [
      ['SELECT @@session.sql_mode', 'STRICT_ALL_TABLES'],
      ['SELECT @@session.time_zone', '+01:00'],
    ],
    kill: (backendId) => `KILL ${backendId}`,
    escapes: [
      'SET SESSION transaction_read_only = 0',
      'SET SESSION TRANSACTION READ WRITE',
      'SET autocommit = 0',
    ],
    readOnlyFlag: ['SELECT @@session.transaction_read_only', [1, '1']],
    readOnlyEngineCode: '1792', // ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION
  },
  sqlite: {
    // The connection turns foreign keys off (options.foreignKeys), so only the startup SQL turns them on.
    startupSql: 'PRAGMA foreign_keys = ON; PRAGMA cache_size = -4321',
    reads: [
      ['PRAGMA foreign_keys', 1],
      ['PRAGMA cache_size', -4321],
    ],
    escapes: ['PRAGMA query_only = OFF', 'PRAGMA query_only = 0'],
    readOnlyFlag: ['PRAGMA query_only', [1]],
    readOnlyEngineCode: 'SQLITE_READONLY',
  },
};

const probeOf = (engine: EngineId): Probe => {
  const probe = PROBES[engine];
  if (!probe) throw new Error(`no probe for ${engine}`);
  return probe;
};

/** The values `probe` reads on `session`. */
async function readBack(session: RuntimeSession, probe: Probe): Promise<CellValue[]> {
  const values: CellValue[] = [];
  for (const [sql] of probe.reads) values.push(await scalar(session, sql));
  return values;
}

const expected = (probe: Probe): CellValue[] => probe.reads.map(([, value]) => value);
const statementCount = (probe: Probe): number => probe.startupSql.split(';').length;

/** Every session key reads the startup values back, each from a session whose startup statements were logged. */
async function expectEverySession(live: Live, id: string, probe: Probe): Promise<void> {
  for (const key of KEYS) {
    const session = await live.internals.connections.session(id, key);
    expect(await readBack(session, probe), key).toEqual(expected(probe));
    expect(startupRuns(live, key), key).toBe(statementCount(probe));
  }
}

/**
 * Ends each session's driver session with `end`, waits until the driver sees it, then expects the next statement to
 * read the startup values again from a new driver session that ran (and logged) the startup statements once more.
 */
async function expectAfterReconnect(
  live: Live,
  id: string,
  probe: Probe,
  end: (session: RuntimeSession) => Promise<void>,
): Promise<void> {
  for (const key of KEYS) {
    const session = await live.internals.connections.session(id, key);
    const before = startupRuns(live, key);
    const ended = session.driver;
    await end(session);
    await until(() => !ended.isAlive(), `${key}'s driver session ended`);
    expect(await readBack(session, probe), key).toEqual(expected(probe));
    expect(session.driver, key).not.toBe(ended);
    expect(startupRuns(live, key) - before, key).toBe(statementCount(probe));
  }
}

/**
 * At level readOnly each escape, alone or after a harmless statement, fails the open with READ_ONLY_VIOLATION naming
 * its statement, and none of its statements ran.
 */
async function expectEscapesRefused(live: Live, id: string, probe: Probe): Promise<void> {
  const harmless = probe.startupSql.split(';')[0] ?? '';
  for (const escape of probe.escapes) {
    await expect(
      reopen(live, id, { safeMode: 'readOnly', startupSql: escape }),
      escape,
    ).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      message: expect.stringMatching(/^Startup SQL, statement 1: /) as string,
    });
  }
  await expect(
    reopen(live, id, { safeMode: 'readOnly', startupSql: `${harmless}; ${probe.escapes[0] ?? ''}` }),
  ).rejects.toMatchObject({
    code: 'READ_ONLY_VIOLATION',
    message: expect.stringMatching(/^Startup SQL, statement 2: /) as string,
  });
  // Every statement is checked before any runs: not even the harmless one ran.
  for (const key of KEYS) expect(startupRuns(live, key), key).toBe(0);
}

/**
 * At level readOnly harmless startup SQL applies and the session stays read-only: the engine's read-only statement
 * follows each startup one, the flag reads on, and the database refuses a write into `table` with its read-only error.
 */
async function expectStillReadOnly(live: Live, id: string, engine: EngineId, probe: Probe, table: string) {
  await reopen(live, id, { safeMode: 'readOnly', startupSql: probe.startupSql });
  const tab = await live.internals.connections.session(id, 'tab:t1');
  expect(await readBack(tab, probe)).toEqual(expected(probe));
  const reapplied = readOnlyStatements(engine)?.(true, true) ?? [];
  expect(logged(live, 'tab:t1').slice(0, statementCount(probe) * (1 + reapplied.length))).toEqual(
    probe.startupSql
      .split(';')
      .flatMap((sql): [string, string][] => [
        ['startup', sql.trim()],
        ...reapplied.map((again): [string, string] => ['app', again]),
      ]),
  );
  expect(probe.readOnlyFlag[1]).toContain(await scalar(tab, probe.readOnlyFlag[0]));
  await expect(tab.execute(`INSERT INTO ${table} (a) VALUES (1)`, opts())).rejects.toMatchObject({
    code: 'READ_ONLY_VIOLATION',
    engineCode: probe.readOnlyEngineCode,
    message: expect.stringMatching(/read-only|read only|readonly/i) as string,
  });
  expect(Number(await scalar(tab, `SELECT COUNT(*) FROM ${table}`))).toBe(0);
}

describe.each(['pg18', 'mysql84'])('startup SQL on %s (CONN-11)', (service) => {
  const target = server(service);
  const probe = probeOf(target.engine);
  const kill = probe.kill;
  if (!kill) throw new Error(`no kill statement for ${target.engine}`);

  it('runs on every session, and again when a session the server ended reconnects', async () => {
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    await reopen(live, 'db', { startupSql: probe.startupSql });
    await expectEverySession(live, 'db', probe);

    const admin = await live.internals.connections.session('admin', 'tab:admin');
    await expectAfterReconnect(live, 'db', probe, async (session) => {
      const backendId = session.driver.backendId;
      if (backendId === null) throw new Error('no backend id');
      await admin.execute(kill(backendId), opts());
    });
  });

  it("can't turn read-only off, and leaves a readOnly session read-only", async () => {
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const setup = await live.internals.connections.session('db', 'tab:setup');
    await setup.execute('CREATE TABLE ro_items (a integer)', opts());

    await expectEscapesRefused(live, 'db', probe);
    await expectStillReadOnly(live, 'db', target.engine, probe, 'ro_items');
  });
});

describe('startup SQL on SQLite (CONN-11)', () => {
  const probe = probeOf('sqlite');

  /** A runtime with connection `lite` open on a new file, foreign keys off. */
  async function liveSqlite(): Promise<Live> {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-core-startup-'));
    const store = createMemoryStore();
    store.connections.save(
      connectionConfig({
        id: 'lite',
        engine: 'sqlite',
        host: null,
        port: null,
        user: null,
        database: null,
        file: path.join(root, 'startup.sqlite'),
        options: { create: 'true', foreignKeys: 'false' },
        safeMode: 'off',
      }),
    );
    const events = recordingEvents();
    // ROB-121: the user chose the file in the connection form, and the core's own folders aren't beside it.
    const paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'tmp'),
      logsDir: path.join(root, 'logs'),
    };
    await savedGrantsOf({ store, paths, logger: silentLogger }).grant('database', [
      path.join(root, 'startup.sqlite'),
    ]);
    const runtime = createRuntime({
      store,
      main: fakeMain().main,
      drivers: createDriverRegistry([sqliteDescriptor]),
      events,
      logger: silentLogger,
      paths,
    });
    cleanups.push(async () => {
      await runtime.connections.close('lite', windowA).catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    });
    await runtime.connections.open('lite', windowA);
    return { runtime, internals: runtimeInternals(runtime), store, events };
  }

  it('runs on every session, and again when a closed session reconnects', async () => {
    const live = await liveSqlite();
    await reopen(live, 'lite', { startupSql: probe.startupSql });
    await expectEverySession(live, 'lite', probe);
    // No server can end a SQLite session: closing its driver session leads to the same reconnect.
    await expectAfterReconnect(live, 'lite', probe, (session) => session.driver.close());
  });

  it("can't turn read-only off, and leaves a readOnly session read-only", async () => {
    const live = await liveSqlite();
    const setup = await live.internals.connections.session('lite', 'tab:setup');
    await setup.execute('CREATE TABLE ro_items (a integer)', opts());

    await expectEscapesRefused(live, 'lite', probe);
    await expectStillReadOnly(live, 'lite', 'sqlite', probe, 'ro_items');
  });
});
