import { markWall, withApp, type Benchmark } from './harness';
import { runWideQuery } from './wide-result';

// PERF-3 (04 §6): the app's own overhead before the first rows appear: the renderer's `grid-first-rows` mark (the
// first grid paint with rows) minus the core's timestamp of the first rows from the driver (test builds record it;
// see packages/core/src/runtime/query/test-timings.ts). Both are wall-clock times on the same machine.
// Budget ≤ 100 ms.

export const perf3: Benchmark = {
  id: 'PERF-3',
  runTimeoutMs: 180_000,
  run: () =>
    withApp(async (running) => {
      const { results } = await runWideQuery(running);
      await results().waitForRows();
      const paintedAt = await markWall(running.page, 'grid-first-rows');
      const timing = (await running.mainHook('queryTimings')).findLast((t) => t.firstRowsAt !== null);
      if (!timing?.firstRowsAt) throw new Error('The core recorded no first rows; is this a test build?');
      return {
        sample: { value: paintedAt - timing.firstRowsAt },
        detail: { resultOpenedToFirstRowsMs: timing.firstRowsAt - timing.resultOpenedAt },
      };
    }),
};
