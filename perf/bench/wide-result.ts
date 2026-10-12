import { BIG_ROWS, WIDE_RESULT_SQL } from '../datasets/postgres-big';
import { newQuery, postgresInUi, type RunningApp } from './harness';

// The 1,000,000 × 20 result PERF-3, PERF-5, PERF-6 and PERF-7 measure (04 §6): computed by the Docker (or
// E2E_POSTGRES_URL) Postgres and run from a query tab, exactly as a user would.

export const WIDE_ROWS = BIG_ROWS;

/** Connects to Postgres in the UI and runs the wide query in a new query tab; returns its editor and results grid. */
export async function runWideQuery(running: RunningApp) {
  await postgresInUi(running);
  const query = await newQuery(running.page, WIDE_RESULT_SQL);
  await query.editor.run();
  return query;
}
