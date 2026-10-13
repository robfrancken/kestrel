import path from 'node:path';

import { BIG_ROWS, BIG_TABLE, ensurePostgresBig } from '../datasets/postgres-big';
import { postgresConnection } from '../../e2e/seed/connections';
import { openConnection } from '../../e2e/seed/fixtures';
import { coreQuery, withApp, type Benchmark } from './harness';

// PERF-8 (04 §6): export the 1,000,000 × 10 `suite_perf_big` from the local Postgres to CSV through the core's
// transfer.export job; rows/s from the job's timings (its startedAt to its job.finished). Budget ≥ 50,000 rows/s.

const EXPORT_TIMEOUT_MS = 600_000;

export const perf8: Benchmark = {
  id: 'PERF-8',
  runTimeoutMs: EXPORT_TIMEOUT_MS + 300_000,
  run: () =>
    withApp(async (running) => {
      const core = running.core;
      const connection = await postgresConnection(core, 'postgres', 'perf postgres');
      await openConnection(core, connection.id);
      await ensurePostgresBig(coreQuery(core, connection.id));
      const filePath = path.join(running.dataDir, 'perf-8.csv');

      const finished = new Map<string, { status: string; at: number; error: string | null }>();
      const off = core.on('job.finished', (event) => {
        finished.set(event.jobId, {
          status: event.status,
          at: Date.now(),
          error: event.error?.message ?? null,
        });
      });
      try {
        const { jobId } = await core.transfer.export({
          source: {
            kind: 'table',
            ref: {
              connectionId: connection.id,
              database: 'postgres',
              schema: 'public',
              name: BIG_TABLE,
              kind: 'table',
            },
            filters: null,
            sort: [],
          },
          format: 'csv',
          options: {},
          filePath,
        });
        const job = (await core.jobs.list()).find((candidate) => candidate.jobId === jobId);
        if (!job) throw new Error(`jobs.list has no job ${jobId}.`);
        const startedAt = Date.parse(job.startedAt);
        const deadline = Date.now() + EXPORT_TIMEOUT_MS;
        await new Promise<void>((resolve, reject) => {
          const check = (): void => {
            if (finished.has(jobId)) resolve();
            else if (Date.now() > deadline)
              reject(new Error(`The export did not finish in ${EXPORT_TIMEOUT_MS} ms.`));
            else setTimeout(check, 100);
          };
          check();
        });
        const end = finished.get(jobId)!;
        if (end.status !== 'ok') throw new Error(`The export ended ${end.status}: ${end.error ?? ''}`);
        const seconds = (end.at - startedAt) / 1000;
        return { sample: { value: BIG_ROWS / seconds }, detail: { seconds } };
      } finally {
        off();
      }
    }),
};
