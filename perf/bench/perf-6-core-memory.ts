import { waitForAllRows, withApp, type Benchmark } from './harness';
import { runWideQuery, WIDE_ROWS } from './wide-result';

// PERF-6 (04 §6): the core process's working set (resident memory) once a 1,000,000-row result has finished
// streaming, with the result store spilling to disk. Budget ≤ 400 MB.

export const perf6: Benchmark = {
  id: 'PERF-6',
  runTimeoutMs: 600_000,
  run: () =>
    withApp(async (running) => {
      const { results } = await runWideQuery(running);
      await waitForAllRows(results(), WIDE_ROWS);
      const pid = await running.mainHook('corePid');
      const core = (await running.mainHook('appMetrics')).find((metric) => metric.pid === pid);
      if (!core) throw new Error(`appMetrics has no process ${pid} (the core).`);
      return { sample: { value: core.workingSetKb / 1024 } };
    }),
};
