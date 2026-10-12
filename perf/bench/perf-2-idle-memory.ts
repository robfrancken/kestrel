import { sqliteConnection } from '../../e2e/seed/connections';
import { ensureSqliteSmall } from '../datasets/sqlite-small';
import { connectInUi, coreQuery, withApp, type Benchmark } from './harness';

// PERF-2 (04 §6): one window with one open SQLite connection, idle for 10 s, then the working sets of every
// process (`app.getAppMetrics()` through the main test hook) summed. Budget ≤ 300 MB.

/** The idle period 04 §6 prescribes: this wait is the measurement's premise, not a stand-in for a condition. */
const IDLE_MS = 10_000;

export const perf2: Benchmark = {
  id: 'PERF-2',
  runTimeoutMs: 120_000,
  run: () =>
    withApp(async (running) => {
      const connection = await sqliteConnection(running.core, running.dataDir, { name: 'perf sqlite' });
      await ensureSqliteSmall(coreQuery(running.core, connection.id));
      // The seeding client's own window port isn't part of "one window, one connection".
      running.core.close();
      await connectInUi(running.page, connection.name);
      await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
      const metrics = await running.mainHook('appMetrics');
      const byType: Record<string, number> = {};
      for (const metric of metrics)
        byType[metric.type] = (byType[metric.type] ?? 0) + metric.workingSetKb / 1024;
      const total = metrics.reduce((sum, metric) => sum + metric.workingSetKb, 0) / 1024;
      return { sample: { value: total }, detail: { processes: metrics.length, mbByType: byType } };
    }),
};
