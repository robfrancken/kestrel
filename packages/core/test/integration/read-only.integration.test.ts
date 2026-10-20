import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { createDriverRegistry } from '#core/server/drivers';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { liveDatabase, server, type Server } from './live';

// C2 gap 18 (SAFE-3, spec 01 §4.5 item 6): switching a connection to read-only while it is open makes its open
// database sessions read-only at once, and switching back makes them writable, on every engine. The writes below go
// straight to the session, past the safety gate, so only the database itself can refuse them.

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

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const SERVER_CHECKS: Record<Server['engine'], { flag: string; on: CellValue[]; off: CellValue[] }> = {
  postgres: { flag: 'SHOW transaction_read_only', on: ['on'], off: ['off'] },
  mysql: { flag: 'SELECT @@session.transaction_read_only', on: [1, '1'], off: [0, '0'] },
  mariadb: { flag: 'SELECT @@session.transaction_read_only', on: [1, '1'], off: [0, '0'] },
};

describe.each(['pg14', 'mysql80', 'mariadb118'])('read-only reaches open sessions on %s', (service) => {
  it('switches an open session to read-only and back', async () => {
    const target = server(service);
    const live = await liveDatabase(target);
    cleanups.push(live.cleanup);
    const check = SERVER_CHECKS[target.engine];
    const tab = await live.internals.connections.session('db', 'tab:t1');
    await tab.execute('CREATE TABLE ro_items (a integer)', opts());
    expect(check.off).toContain(await scalar(tab, check.flag));

    const config = live.store.connections.get('db');
    if (!config) throw new Error('no config');
    live.store.connections.save({ ...config, safeMode: 'readOnly' });
    expect(check.on).toContain(await scalar(tab, check.flag));
    await expect(tab.execute('INSERT INTO ro_items (a) VALUES (1)', opts())).rejects.toMatchObject({});

    live.store.connections.save({ ...config, safeMode: 'off' });
    expect(check.off).toContain(await scalar(tab, check.flag));
    await expect(tab.execute('INSERT INTO ro_items (a) VALUES (2)', opts())).resolves.toMatchObject({});
  });
});

describe('read-only reaches open sessions on SQLite', () => {
  it('switches an open session to read-only and back', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-core-readonly-'));
    const store = createMemoryStore();
    store.connections.save(
      connectionConfig({
        id: 'lite',
        engine: 'sqlite',
        host: null,
        port: null,
        user: null,
        database: null,
        file: path.join(root, 'ro.sqlite'),
        options: { create: 'true' },
        safeMode: 'off',
      }),
    );
    // ROB-121: the user chose the file in the connection form, and the core's own folders aren't beside it.
    const paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'tmp'),
      logsDir: path.join(root, 'logs'),
    };
    await savedGrantsOf({ store, paths, logger: silentLogger }).grant('database', [
      path.join(root, 'ro.sqlite'),
    ]);
    const runtime = createRuntime({
      store,
      main: fakeMain().main,
      drivers: createDriverRegistry([sqliteDescriptor]),
      events: recordingEvents(),
      logger: silentLogger,
      paths,
    });
    cleanups.push(async () => {
      await runtime.connections.close('lite', windowA).catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    });
    await runtime.connections.open('lite', windowA);
    const tab = await runtimeInternals(runtime).connections.session('lite', 'tab:t1');
    await tab.execute('CREATE TABLE ro_items (a integer)', opts());
    await tab.execute('CREATE TEMP TABLE scratch (a integer)', opts());
    await tab.execute('INSERT INTO scratch (a) VALUES (7)', opts());
    expect(await scalar(tab, 'PRAGMA query_only')).toBe(0);

    const config = store.connections.get('lite');
    if (!config) throw new Error('no config');
    store.connections.save({ ...config, safeMode: 'readOnly' });
    expect(await scalar(tab, 'PRAGMA query_only')).toBe(1);
    await expect(tab.execute('INSERT INTO ro_items (a) VALUES (1)', opts())).rejects.toMatchObject({});

    // The session switched in place: its TEMP table is still there (review I2).
    expect(await scalar(tab, 'SELECT a FROM scratch')).toBe(7);

    store.connections.save({ ...config, safeMode: 'off' });
    expect(await scalar(tab, 'PRAGMA query_only')).toBe(0);
    expect(await scalar(tab, 'SELECT a FROM scratch')).toBe(7);
    await expect(tab.execute('INSERT INTO ro_items (a) VALUES (2)', opts())).resolves.toMatchObject({});
  });
});
