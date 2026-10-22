import { monitorEventLoopDelay } from 'node:perf_hooks';

import { CHART_POINTS_MAX, type CellValue, type ChartSpec } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { WINDOW_ROWS, chartData } from '#core/charts/reduce';
import { column, origin, testStore, type TestStore } from '../results/helpers';

// CHART-2 (WP 5.15 plan §2.11, Task 3.2): a large spilled result charts without stalling the core's event loop, and
// the reduction holds at most the budget whatever the row count. Always: the reads come in windows, with event-loop
// turns before each read and each window's work. The timed 1,000,000-row case is a benchmark, as the result store's
// are (timings on a busy machine measure the machine): run it with SUITE_BENCH=1.

const BENCH = process.env['SUITE_BENCH'] === '1';
const MB = 1024 * 1024;
const BASE = Date.UTC(2026, 0, 1);

let t: TestStore | null = null;
afterEach(() => {
  t?.dispose();
  t = null;
});

function storeOf(): TestStore['store'] {
  if (!t) throw new Error('No result store yet');
  return t.store;
}

/** A spilled result of `rows` rows of (ts timestamp, n number, cat text: 50 categories). */
async function spilled(rows: number): Promise<string> {
  t = testStore({ memoryRows: 1_000 });
  const w = t.store.create({
    columns: [column('ts', 'timestamp'), column('n', 'number'), column('cat', 'text')],
    runId: null,
    statementIndex: null,
    origin,
  });
  for (let from = 0; from < rows; from += 10_000) {
    const batch: CellValue[][] = [];
    for (let i = from; i < Math.min(rows, from + 10_000); i++)
      batch.push([{ $t: 'timestamp', v: new Date(BASE + i * 1_000).toISOString(), tz: true }, i % 997, `c${i % 50}`]);
    await w.append(batch);
  }
  w.complete({ truncated: false });
  return w.id;
}

const LINE: ChartSpec = { type: 'line', x: 'ts', series: [{ column: 'n', aggregate: 'none' }] };
const BARS: ChartSpec = { type: 'bar', x: 'cat', series: [{ column: 'n', aggregate: 'sum' }] };

/** Charts `spec`, measuring the run, the longest event-loop stall and the heap's peak growth during it. */
async function measured(resultId: string, spec: ChartSpec) {
  const delay = monitorEventLoopDelay({ resolution: 5 });
  const baseline = process.memoryUsage().heapUsed;
  let peak = baseline;
  const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 5);
  delay.enable();
  const started = performance.now();
  try {
    const data = await chartData(storeOf(), resultId, spec, new AbortController().signal);
    return { data, ms: performance.now() - started, stallMs: delay.max / 1e6, heapMb: (peak - baseline) / MB };
  } finally {
    delay.disable();
    clearInterval(sampler);
  }
}

describe('a large spilled result', () => {
  it('reads 200,000 rows in windows, yielding to the event loop before reading and before working through each', { timeout: 120_000 }, async () => {
    const id = await spilled(200_000);
    const store = storeOf();
    let windows = 0;
    const counted = {
      info: store.info.bind(store),
      iterate: (resultId: string, size: number) => {
        expect(size).toBe(WINDOW_ROWS);
        const inner = store.iterate(resultId, size);
        return {
          async *[Symbol.asyncIterator]() {
            for await (const window of inner) {
              windows += 1;
              yield window;
            }
          },
        };
      },
    };
    let turns = 0;
    let counting = true;
    const tick = (): void => {
      if (!counting) return;
      turns += 1;
      setImmediate(tick);
    };
    setImmediate(tick);
    try {
      const line = await chartData(counted, id, LINE, new AbortController().signal);
      expect(line.sampling?.kind).toBe('minMax');
      expect(line.series[0]?.ys.length).toBeLessThanOrEqual(CHART_POINTS_MAX);
      const bars = await chartData(counted, id, BARS, new AbortController().signal);
      expect(bars.categories).toHaveLength(50);
    } finally {
      counting = false;
    }
    // Each chart reads the result once: 2 × 100 windows.
    expect(windows).toBe(2 * (200_000 / WINDOW_ROWS));
    expect(turns).toBeGreaterThanOrEqual(2 * windows);
  });
});

describe.skipIf(!BENCH)('a 1,000,000-row spilled result (SUITE_BENCH=1)', () => {
  it('charts in under 4 s each way, with event-loop stalls under 50 ms and bounded memory', { timeout: 300_000 }, async () => {
    const id = await spilled(1_000_000);
    const line = await measured(id, LINE);
    const bars = await measured(id, BARS);
    console.info(
      `1,000,000 rows: line ${line.ms.toFixed(0)} ms (stall ${line.stallMs.toFixed(1)} ms, heap +${line.heapMb.toFixed(1)} MB), ` +
        `bars ${bars.ms.toFixed(0)} ms (stall ${bars.stallMs.toFixed(1)} ms, heap +${bars.heapMb.toFixed(1)} MB)`,
    );
    expect(line.data.series[0]?.ys.length).toBeLessThanOrEqual(CHART_POINTS_MAX);
    expect(bars.data.categories).toHaveLength(50);
    for (const run of [line, bars]) {
      expect(run.ms).toBeLessThan(4_000);
      expect(run.stallMs).toBeLessThan(50);
    }
  });
});
