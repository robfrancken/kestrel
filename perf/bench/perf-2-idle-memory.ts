import { sqliteConnection } from '../../e2e/seed/connections';
import { ensureSqliteSmall } from '../datasets/sqlite-small';
import { connectFromWelcome, coreQuery, launch, privateFootprint, relaunch, type Benchmark } from './harness';

// PERF-2 (00 §6, 04 §6): after connecting to a local SQLite database and idling 10 s, with one window, the private
// footprint summed over every process (gated, ≤ 200 MB) and the working set from `app.getAppMetrics()` (reported).
// The database is seeded in a first launch; the app is then quit and started again, as a user would start it,
// so nothing of the seeding (a reloaded page, the seeding client's sessions) is left in the measurement.

/** The idle period 04 §6 prescribes: this wait is the measurement's premise, not a stand-in for a condition. */
const IDLE_MS = 10_000;

export const perf2: Benchmark = {
  id: 'PERF-2',
  runTimeoutMs: 180_000,
  run: async () => {
    const seeding = await launch();
    let running = seeding;
    try {
      const connection = await sqliteConnection(seeding.core, seeding.dataDir, { name: 'perf sqlite' });
      await ensureSqliteSmall(coreQuery(seeding.core, connection.id));
      running = await relaunch(seeding);
      await connectFromWelcome(running.page, connection.name);
      // The measuring client's own window port isn't part of "one window, one connection".
      running.core.close();
      await new Promise((resolve) => setTimeout(resolve, IDLE_MS));

      const metrics = await running.mainHook('appMetrics');
      const workingSet: Record<string, number> = {};
      for (const metric of metrics)
        workingSet[metric.type] = (workingSet[metric.type] ?? 0) + metric.workingSetKb / 1024;
      const footprint = await privateFootprint(
        running.app,
        metrics.map((metric) => metric.pid),
        running.dataDir,
      );
      const byType: Record<string, number> = {};
      for (const metric of metrics)
        byType[metric.type] = (byType[metric.type] ?? 0) + (footprint.byPid[metric.pid] ?? 0);
      return {
        sample: {
          value: footprint.totalMb,
          'working-set': metrics.reduce((sum, metric) => sum + metric.workingSetKb, 0) / 1024,
        },
        detail: {
          processes: metrics.length,
          footprintSource: footprint.source,
          footprintMbByType: byType,
          mbByType: workingSet,
        },
      };
    } finally {
      await running.close();
    }
  },
};
