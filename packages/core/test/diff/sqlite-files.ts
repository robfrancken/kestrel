import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DiffOptions, SchemaDiff } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach } from 'vitest';

import { applySchemaDiff, compareSchemas, scriptDiff } from '#core/diff';
import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { OPTIONS } from './models';

// Two real SQLite files in process (WP 5.12): connection `src` and connection `dst`, filled with SQL, and schema diff
// between them as the handlers run it.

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

export async function twoFiles(source: string[], target: string[]) {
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
  const events = recordingEvents();
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([sqliteDescriptor]),
    events,
    logger: silentLogger,
    paths,
  });
  cleanups.push(async () => {
    for (const id of Object.keys(files)) await runtime.connections.close(id, windowA).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  });
  const internals = runtimeInternals(runtime);
  /** Runs SQL on a connection's query tab, as a user would. */
  const run = async (id: string, statements: string[]) => {
    await runtime.connections.open(id, windowA);
    const tab = await internals.connections.session(id, 'tab:t1');
    for (const sql of statements) await tab.execute(sql, discard());
  };
  /** The rows a query returns on a connection's query tab. */
  const rows = async (id: string, sql: string) => {
    const tab = await internals.connections.session(id, 'tab:t1');
    const out: unknown[][] = [];
    await tab.execute(sql, { ...discard(), onRows: (batch) => (out.push(...batch), Promise.resolve()) });
    return out;
  };
  await run('src', source);
  await run('dst', target);
  const services = { ...runtime, store, events, logger: silentLogger } as unknown as CoreServices;
  const scope = (connectionId: string) => ({ connectionId, database: null, schema: null });
  const compare = (options: Partial<DiffOptions> = {}) =>
    compareSchemas(
      services,
      { source: scope('src'), target: scope('dst'), options: { ...OPTIONS, ...options } },
      windowA,
      new AbortController().signal,
    );
  const all = (diff: SchemaDiff) => diff.items.map((i) => i.id);
  const script = (diff: SchemaDiff) => scriptDiff(services, { diffId: diff.diffId, selection: all(diff) });
  const apply = (diff: SchemaDiff) =>
    applySchemaDiff(services, { diffId: diff.diffId, selection: all(diff) });
  return { compare, script, apply, run, rows, services, store };
}
