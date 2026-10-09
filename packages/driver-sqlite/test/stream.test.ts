import { monitorEventLoopDelay } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import { connectSqlite } from '../src/session';
import { params, signal } from './support';

// Acceptance criterion 3: a 1,000,000-row query streams with bounded memory, and the main thread (the core's event
// loop) never waits on SQLite. Slow, so it runs only with SUITE_BENCH=1:
//   SUITE_BENCH=1 pnpm vitest run packages/driver-sqlite/test/stream.test.ts

const ROWS = 1_000_000;
const MB = 1024 * 1024;

describe.skipIf(!process.env['SUITE_BENCH'])('streaming 1,000,000 rows', () => {
  it('keeps main-thread stalls under 50 ms and memory bounded with a slow consumer', async () => {
    const session = await connectSqlite(params(), signal());
    const histogram = monitorEventLoopDelay({ resolution: 5 });
    global.gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    let heapPeak = heapBefore;
    let total = 0;
    let batches = 0;
    const started = performance.now();
    histogram.enable();
    try {
      await session.execute(
        `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ${ROWS})
         SELECT x, 'row ' || x AS label, x * 0.5 AS half FROM n`,
        {
          signal: signal(),
          batchSize: 5000,
          onColumns: () => undefined,
          async onRows(rows) {
            total += rows.length;
            // A slow consumer: the worker must wait, not pile batches up in memory.
            if (++batches % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 5));
            heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
          },
        },
      );
    } finally {
      histogram.disable();
      await session.close();
    }
    const seconds = (performance.now() - started) / 1000;
    const maxStallMs = histogram.max / 1e6;
    const heapGrowthMb = (heapPeak - heapBefore) / MB;
    // The numbers the PR reports.
    process.stdout.write(
      `streamed ${total} rows in ${seconds.toFixed(1)} s; max event-loop delay ${maxStallMs.toFixed(1)} ms; ` +
        `p99 ${(histogram.percentile(99) / 1e6).toFixed(1)} ms; main heap growth ${heapGrowthMb.toFixed(1)} MB\n`,
    );
    expect(total).toBe(ROWS);
    expect(maxStallMs).toBeLessThan(50);
    expect(heapGrowthMb).toBeLessThan(64);
  }, 120_000);
});
