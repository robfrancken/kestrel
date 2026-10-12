import { percentile } from '../stats';
import { gridRowCount, withApp, type Benchmark } from './harness';
import { runWideQuery, WIDE_ROWS } from './wide-result';

// PERF-7 (04 §6): while the 1,000,000-row result streams in, type into the editor at 10 keys/s and measure each
// key's event-to-next-frame latency (keydown's timestamp to the next requestAnimationFrame); the sample is the p95.
// Budget p95 ≤ 100 ms.

const KEYS = 'select perf seven typing while rows stream in'.replaceAll(' ', '_');
/** 10 keys/s, as 04 §6 prescribes: the pace of the input is the measurement's premise. */
const KEY_INTERVAL_MS = 100;

export const perf7: Benchmark = {
  id: 'PERF-7',
  runTimeoutMs: 600_000,
  run: () =>
    withApp(async (running) => {
      const page = running.page;
      const { editor, results } = await runWideQuery(running);
      const grid = results();
      await grid.waitForRows();
      await editor.focus();
      await page.keyboard.press('ControlOrMeta+End');
      await page.evaluate(() => {
        const latencies: number[] = [];
        (window as unknown as { perfLatencies: number[] }).perfLatencies = latencies;
        document.addEventListener(
          'keydown',
          (event) => {
            const at = event.timeStamp;
            requestAnimationFrame(() => latencies.push(performance.now() - at));
          },
          { capture: true },
        );
      });
      const rowsBefore = await gridRowCount(grid);
      await page.keyboard.type(KEYS, { delay: KEY_INTERVAL_MS });
      const rowsAfter = await gridRowCount(grid);
      const latencies = await page.evaluate(
        () => (window as unknown as { perfLatencies: number[] }).perfLatencies,
      );
      if (latencies.length === 0) throw new Error('No key reached the page.');
      return {
        sample: { value: percentile(latencies, 95) },
        detail: {
          keys: latencies.length,
          maxMs: Math.max(...latencies),
          rowsWhileTyping: [rowsBefore, rowsAfter],
          streamedThroughout: rowsAfter < WIDE_ROWS,
        },
      };
    }),
};
