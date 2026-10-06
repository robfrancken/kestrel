import { monitorEventLoopDelay } from 'node:perf_hooks';

import type { CellValue } from '@suite/contracts';
import { createFakeDialect, createFakeDriver, fakeSql, type ConnectParams } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { columns, numbered, origin, testStore, type TestStore } from './helpers';

// Backpressure and the large-result budget (spec 1.6 acceptance criterion 4). The 1,000,000-row cases are
// benchmarks: run them with SUITE_BENCH=1.

const BENCH = process.env['SUITE_BENCH'] === '1';
const MB = 1024 * 1024;

let t: TestStore | null = null;
afterEach(() => {
  t?.dispose();
  t = null;
});

describe('backpressure', () => {
  it('append resolves only once its rows are stored, across spill slices', async () => {
    t = testStore({ memoryRows: 100, sliceMs: 0.01 });
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await w.append(numbered(0, 200));
    expect(t.store.tierOf(w.id)).toBe('spill');
    const pending = w.append(numbered(200, 20_200));
    let settled = false;
    void pending.then(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(t.store.info(w.id).rowCount).toBeLessThan(20_200);
    await pending;
    expect(t.store.info(w.id).rowCount).toBe(20_200);
    expect(t.store.rows(w.id, 20_199, 1)).toEqual(numbered(20_199, 20_200));
  });

  it('appends wait for one another, in order', async () => {
    t = testStore({ memoryRows: 10 });
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await Promise.all([
      w.append(numbered(0, 500)),
      w.append(numbered(500, 1000)),
      w.append(numbered(1000, 1500)),
    ]);
    expect(t.store.rows(w.id, 0, 5000)).toEqual(numbered(0, 1500));
  });
});

const params: ConnectParams = {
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
  applicationName: 'bench',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
};

const noRows = {
  batchSize: 1000,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

describe.skipIf(!BENCH)('a 1,000,000-row stream (SUITE_BENCH=1)', () => {
  it('stays under 400 MB RSS and 50 ms stalls while ingesting, and serves any window in < 20 ms', async () => {
    const ROWS = 1_000_000;
    const fake = createFakeDriver();
    const session = await fake.descriptor.connect(params, new AbortController().signal);
    const ref = { schema: 'public', name: 'big' };
    await session.execute(fakeSql.generate(ref, ROWS), { ...noRows, signal: new AbortController().signal });
    const sql = createFakeDialect().select({
      ref: { connectionId: '', database: null, schema: 'public', name: 'big', kind: 'table' },
      columns: null,
      filters: null,
      sort: [],
      limit: ROWS,
      offset: 0,
    });

    t = testStore();
    const store = t.store;
    let writer: ReturnType<typeof store.create> | null = null;
    let peakRss = process.memoryUsage().rss;
    const sampler = setInterval(() => {
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }, 20);
    const delay = monitorEventLoopDelay({ resolution: 5 });
    delay.enable();
    const started = performance.now();
    await session.execute(sql, {
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: (cols) => {
        writer = store.create({ columns: cols, runId: 'bench', statementIndex: 0, origin });
      },
      onRows: (rows: CellValue[][]) => {
        if (!writer) throw new Error('rows before columns');
        return writer.append(rows);
      },
    });
    delay.disable();
    clearInterval(sampler);
    const w = writer as unknown as { id: string; complete(o: { truncated: boolean }): void };
    w.complete({ truncated: false });
    const ingestMs = performance.now() - started;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    const maxStallMs = delay.max / 1e6;

    expect(store.info(w.id)).toMatchObject({ rowCount: ROWS, complete: true });
    expect(store.tierOf(w.id)).toBe('spill');

    const windowTimes: number[] = [];
    for (let i = 0; i < 50; i++) {
      const offset = Math.floor(Math.random() * (ROWS - 5000));
      const t0 = performance.now();
      const rows = store.rows(w.id, offset, 5000);
      windowTimes.push(performance.now() - t0);
      expect(rows[0]).toEqual([offset + 1, `row ${offset + 1}`]);
    }
    const slowestWindow = Math.max(...windowTimes);

    console.info(
      `[bench] ingest ${Math.round(ingestMs)} ms, peak RSS ${Math.round(peakRss / MB)} MB, ` +
        `max event-loop stall ${maxStallMs.toFixed(1)} ms, slowest 5,000-row window ${slowestWindow.toFixed(1)} ms`,
    );
    expect(peakRss).toBeLessThan(400 * MB);
    expect(maxStallMs).toBeLessThan(50);
    expect(slowestWindow).toBeLessThan(20);
    await session.close();
  }, 120_000);
});
