import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EventPayload, ObjectRef, ResultInfo } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import { waitForRun } from '../query/setup';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { createItems, liveDatabase, server } from './live';

// Editable query results against real databases (WP 3.1, acceptance criterion 1): single-table selects with their
// key are editable, through aliases too; joins, aggregates, expressions and selects without the key are not.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface Target {
  label: string;
  open: () => Promise<{
    run: (sql: string) => Promise<ResultInfo>;
    ref: ObjectRef;
  }>;
}

type Live = Pick<Awaited<ReturnType<typeof liveDatabase>>, 'internals' | 'events'>;

/** Runs `sql` on a query tab and returns the result query.resultOpened reported. */
async function runOn(live: Live, connectionId: string, sql: string): Promise<ResultInfo | null> {
  const started = await live.internals.queries.run(
    { connectionId, sessionKey: 'tab:q', sql, sqlOffset: 0 },
    windowA,
  );
  if (started.status !== 'started') throw new Error('expected the run to start');
  const run = await waitForRun(live.events, started.runId, 15_000);
  const failed = run.finished.find((f) => f.status !== 'ok');
  if (failed) throw new Error(`${sql}: ${failed.error?.message ?? failed.status}`);
  const opened = run.events.find((e) => e.event === 'query.resultOpened');
  return opened ? (opened.payload as EventPayload<'query.resultOpened'>).result : null;
}

/** Runs a select and returns its result. */
async function select(live: Live, sql: string): Promise<ResultInfo> {
  const result = await runOn(live, 'db', sql);
  if (!result) throw new Error(`${sql} opened no result`);
  return result;
}

function serverTarget(service: string): Target {
  const target = server(service);
  return {
    label: target.label,
    async open() {
      const live = await liveDatabase(target);
      cleanups.push(live.cleanup);
      const ref = await createItems(live, target.engine);
      await runOn(live, 'db', `INSERT INTO items (label) VALUES ('a'), ('b'), ('b')`);
      await runOn(
        live,
        'db',
        'CREATE VIEW items_pairs AS SELECT a.id, b.label FROM items a JOIN items b ON b.id = a.id + 1',
      );
      return { ref, run: (sql) => select(live, sql) };
    },
  };
}

const sqlite: Target = {
  label: 'sqlite',
  async open() {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-core-editable-'));
    const file = path.join(root, 'items.sqlite');
    writeFileSync(file, '');
    const store = createMemoryStore();
    store.connections.save(
      connectionConfig({
        id: 'db',
        engine: 'sqlite',
        safeMode: 'off',
        host: null,
        port: null,
        database: null,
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
    const live = { internals: runtimeInternals(runtime), events };
    await runtime.connections.open('db', windowA);
    cleanups.push(async () => {
      await runtime.connections.close('db', windowA).catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    });
    await runOn(live, 'db', 'CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT)');
    await runOn(live, 'db', `INSERT INTO items (label) VALUES ('a'), ('b'), ('b')`);
    await runOn(
      live,
      'db',
      'CREATE VIEW items_pairs AS SELECT a.id, b.label FROM items a JOIN items b ON b.id = a.id + 1',
    );
    const ref: ObjectRef = {
      connectionId: 'db',
      database: 'main',
      schema: null,
      name: 'items',
      kind: 'table',
    };
    return { ref, run: (sql) => select(live, sql) };
  },
};

describe.each([serverTarget('pg14'), serverTarget('mysql80'), serverTarget('mariadb118'), sqlite])(
  'editable results on $label',
  (target: Target) => {
    it('marks single-table selects with the key editable, and the rest not editable with the reason', async () => {
      const { run, ref } = await target.open();
      expect(await run('SELECT * FROM items')).toMatchObject({
        editable: { table: ref, keyColumns: ['id'] },
        notEditableReason: null,
      });
      expect(await run('SELECT id AS pk, label AS n FROM items WHERE id > 0')).toMatchObject({
        editable: { table: ref, keyColumns: ['pk'] },
        notEditableReason: null,
      });
      const reasons = {
        join: (await run('SELECT a.id, b.label FROM items a JOIN items b ON a.id = b.id')).notEditableReason,
        aggregate: (await run('SELECT label, count(*) AS c FROM items GROUP BY label')).notEditableReason,
        expression: (await run('SELECT id, id + 1 AS next FROM items')).notEditableReason,
        noKey: (await run('SELECT label FROM items')).notEditableReason,
        literal: (await run('SELECT 1 AS one')).notEditableReason,
        selfJoinView: (await run('SELECT * FROM items_pairs')).editable,
      };
      expect(reasons).toEqual({
        join: 'multipleTables',
        aggregate: 'computedColumns',
        expression: 'computedColumns',
        noKey: 'noKeyColumns',
        literal: 'unknownSource',
        selfJoinView: null,
      });
    });
  },
);
