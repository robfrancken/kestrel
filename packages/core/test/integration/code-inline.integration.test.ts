import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CodeBinding, CodeInlineResult } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import handlers from '#core/applets/code/handlers/queries';
import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { waitForRun } from '../query/setup';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { liveDatabase, server } from './live';

// Query-lens design §4.6 "Integration": a captured query's Laravel bindings inlined through each engine's open
// connection, then explained through query.run with options.explain, on Postgres 18, MySQL 8.4, MariaDB 11.8 and
// SQLite. MySQL's NO_BACKSLASH_ESCAPES comes from the connection's startup SQL: the dialect reads the session's
// sql_mode after it ran (ROB-96).

type Engine = 'postgres' | 'mysql' | 'mariadb' | 'sqlite';

const execute = (session: RuntimeSession, sql: string) =>
  session.execute(sql, {
    origin: 'editor',
    signal: new AbortController().signal,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  });

const TABLES: Record<Engine, string> = {
  postgres:
    'CREATE TABLE items (id integer, amount double precision, label text, created timestamp, flag integer)',
  mysql: 'CREATE TABLE items (id int, amount double, label varchar(200), created datetime, flag int)',
  mariadb: 'CREATE TABLE items (id int, amount double, label varchar(200), created datetime, flag int)',
  sqlite: 'CREATE TABLE items (id integer, amount real, label text, created text, flag integer)',
};

/** Every kind of value Laravel's prepareBindings sends, with the column it is compared with. */
const BINDINGS: Array<[string, string, CodeBinding]> = [
  ['an int', 'id', 42],
  ['a negative int', 'id', -7],
  ['a float', 'amount', 12.5],
  ['a quote', 'label', "it's"],
  ['a backslash', 'label', 'C:\\temp\\'],
  ['a backslash before a quote', 'label', "a\\'b"],
  ['a newline', 'label', 'two\nlines'],
  ['Unicode', 'label', 'ünïcödé 😀'],
  ['an injection attempt', 'label', "x'; DROP TABLE items; --"],
  ['null', 'label', null],
  ['a boolean as prepareBindings sends it', 'flag', 1],
  ['a date as text', 'created', '2026-10-19 10:00:00'],
];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A runtime with connection `db` open on a SQLite file. */
async function liveSqlite() {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-code-inline-'));
  const file = path.join(root, 'app.db');
  // An empty file is a new SQLite database.
  writeFileSync(file, '');
  const store = createMemoryStore();
  store.connections.save(
    connectionConfig({
      id: 'db',
      engine: 'sqlite',
      host: null,
      port: null,
      user: null,
      file,
    }),
  );
  const events = recordingEvents();
  // ROB-121: the user chose the file in the connection form, and the core's own folders aren't beside it.
  const paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'tmp'),
    logsDir: path.join(root, 'logs'),
  };
  await savedGrantsOf({ store, paths, logger: silentLogger }).grant('database', [file]);
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([sqliteDescriptor]),
    events,
    logger: silentLogger,
    paths,
  });
  await runtime.connections.open('db', windowA);
  const cleanup = async () => {
    await runtime.connections.close('db', windowA).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  };
  return { runtime, internals: runtimeInternals(runtime), events, cleanup };
}

const TARGETS: Array<[string, Engine]> = [
  ['pg18', 'postgres'],
  ['mysql84', 'mysql'],
  ['mariadb118', 'mariadb'],
  ['sqlite', 'sqlite'],
];

describe.each(TARGETS)('inline and explain on %s', (service, engine) => {
  it('explains every kind of binding, filled in, without an error', async () => {
    const live = engine === 'sqlite' ? await liveSqlite() : await liveDatabase(server(service));
    cleanups.push(live.cleanup);
    const session = await live.internals.connections.session('db', 'tab:setup');
    await execute(session, TABLES[engine]);
    const services = {
      connections: live.runtime.connections,
      logger: silentLogger,
    } as unknown as CoreServices;
    const inline = handlers['code.queries.inline'] as (
      params: unknown,
      ctx: unknown,
    ) => Promise<CodeInlineResult>;

    for (const [label, column, value] of BINDINGS) {
      const sql = `select * from items where ${column} = ? and id >= ?`;
      const result = await inline(
        { connectionId: 'db', sql, bindings: [value, 0] },
        { services, origin: windowA, signal: new AbortController().signal },
      );
      expect(result, label).toMatchObject({ inlined: true });

      const started = await live.internals.queries.run(
        {
          connectionId: 'db',
          sessionKey: 'tab:t1',
          sql: result.sql,
          sqlOffset: 0,
          options: { explain: true },
        },
        windowA,
      );
      expect(started.status, label).toBe('started');
      if (started.status !== 'started') continue;
      expect(started.statements, label).toHaveLength(1);
      const run = await waitForRun(live.events, started.runId, 20_000);
      expect(
        run.finished.map((finished) => finished.status),
        label,
      ).toEqual(['ok']);
      const resultId = run.finished[0]?.resultId;
      expect(resultId, label).toBeTruthy();
      expect(live.runtime.results.info(resultId as string).rowCount, label).toBeGreaterThan(0);
    }
  });
});

describe.each(['mysql84', 'mariadb118'])(
  'inline with NO_BACKSLASH_ESCAPES from startup SQL on %s',
  (service) => {
    it('writes a backslash as the session reads it', async () => {
      const live = await liveDatabase(server(service));
      cleanups.push(live.cleanup);
      await live.runtime.connections.close('db', windowA);
      const config = live.store.connections.get('db');
      if (!config) throw new Error('no connection db');
      live.store.connections.save({
        ...config,
        startupSql: "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES'",
      });
      await live.runtime.connections.open('db', windowA);
      const services = {
        connections: live.runtime.connections,
        logger: silentLogger,
      } as unknown as CoreServices;
      const inline = handlers['code.queries.inline'] as (
        params: unknown,
        ctx: unknown,
      ) => Promise<CodeInlineResult>;

      const value = 'C:\\temp\\x';
      const result = await inline(
        { connectionId: 'db', sql: 'select ? as v', bindings: [value] },
        { services, origin: windowA, signal: new AbortController().signal },
      );
      expect(result).toMatchObject({ inlined: true, sql: "select 'C:\\temp\\x' as v" });
      const rows: unknown[][] = [];
      const tab = await live.internals.connections.session('db', 'tab:t1');
      await tab.execute(result.sql, {
        origin: 'editor',
        signal: new AbortController().signal,
        batchSize: 100,
        onColumns: () => undefined,
        onRows: (batch) => {
          rows.push(...batch);
          return Promise.resolve();
        },
      });
      expect(rows).toEqual([[value]]);
    });
  },
);
