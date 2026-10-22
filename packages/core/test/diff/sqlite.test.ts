import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SchemaDiff } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { splitStatements } from '@suite/sql-tools';
import { afterEach, describe, expect, it } from 'vitest';

import { compareSchemas, scriptDiff } from '#core/diff';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { savedGrantsOf } from '#core/files';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { OPTIONS, summary } from './models';

// Schema diff on two real SQLite files, in process (WP 5.12, DIFF-1 for SQLite): compare, run the whole script on the
// target, and compare again to find nothing. SQLite rebuilds a table for a key or check change.

const SOURCE = [
  'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT)',
  `CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
     total REAL CHECK (total >= 0), note TEXT)`,
  'CREATE INDEX orders_customer_idx ON orders (customer_id)',
  'CREATE TABLE audit (id INTEGER PRIMARY KEY, action TEXT NOT NULL)',
  'CREATE VIEW order_totals AS SELECT customer_id, sum(total) AS total FROM orders GROUP BY customer_id',
  "CREATE TRIGGER orders_audit AFTER INSERT ON orders BEGIN INSERT INTO audit (action) VALUES ('order'); END",
];

const TARGET = [
  'CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)',
  'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), total REAL, legacy TEXT)',
  'CREATE TABLE legacy (id INTEGER PRIMARY KEY)',
];

const discard = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function twoFiles() {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-diff-sqlite-'));
  const store = createMemoryStore();
  const paths = {
    dataDir: path.join(root, 'data'),
    tempDir: path.join(root, 'tmp'),
    logsDir: path.join(root, 'logs'),
  };
  const files = { src: path.join(root, 'source.sqlite'), dst: path.join(root, 'target.sqlite') };
  for (const [id, file] of Object.entries(files))
    store.connections.save(
      connectionConfig({
        id,
        name: id,
        engine: 'sqlite',
        host: null,
        port: null,
        user: null,
        database: null,
        file,
        options: { create: 'true' },
        safeMode: 'off',
      }),
    );
  // The user chose both files in the connection form (ROB-121).
  await savedGrantsOf({ store, paths, logger: silentLogger }).grant('database', Object.values(files));
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([sqliteDescriptor]),
    events: recordingEvents(),
    logger: silentLogger,
    paths,
  });
  cleanups.push(async () => {
    for (const id of Object.keys(files)) await runtime.connections.close(id, windowA).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  });
  const internals = runtimeInternals(runtime);
  const run = async (id: string, statements: string[]) => {
    await runtime.connections.open(id, windowA);
    const tab = await internals.connections.session(id, 'tab:t1');
    for (const sql of statements) await tab.execute(sql, discard());
  };
  await run('src', SOURCE);
  await run('dst', TARGET);
  const services = runtime as unknown as CoreServices;
  const scope = (connectionId: string) => ({ connectionId, database: null, schema: null });
  const compare = () =>
    compareSchemas(
      services,
      { source: scope('src'), target: scope('dst'), options: OPTIONS },
      windowA,
      new AbortController().signal,
    );
  const script = (diff: SchemaDiff) =>
    scriptDiff(services, { diffId: diff.diffId, selection: diff.items.map((i) => i.id) });
  return { compare, script, run };
}

describe('schema diff on SQLite', () => {
  it('finds every kind of difference between two files, and the script removes them all', async () => {
    const { compare, script, run } = await twoFiles();
    const diff = await compare();
    expect(summary(diff)).toEqual([
      'table:added:audit',
      'table:changed:customers',
      'column:added:name',
      'table:removed:legacy',
      'table:changed:orders',
      'column:removed:legacy',
      'column:added:note',
      'index:added:orders_customer_idx',
      // The driver names an unnamed check itself.
      'constraint:added:orders_check_1',
      'foreignKey:changed:orders_fk_1',
      'trigger:added:orders_audit',
      'view:added:order_totals',
    ]);
    const scripted = script(diff);
    // The rebuild brings its own transaction control.
    expect(scripted.transactional).toBe(false);
    expect(splitStatements(scripted.text, 'sqlite').map((s) => s.text.trim())).toEqual(
      scripted.statements.map((s) => s.trim()),
    );
    await run('dst', scripted.statements);
    expect(summary(await compare())).toEqual([]);
  });
});
