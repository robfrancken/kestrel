import type { QueryFn } from './types.ts';

// A small SQLite table for PERF-2 (idle memory with one open connection), in the run's own database file.

export const SMALL_TABLE = 'suite_perf_small';
export const SMALL_ROWS = 1000;

/** Creates and fills `suite_perf_small` unless it already has its rows. */
export async function ensureSqliteSmall(query: QueryFn): Promise<'created' | 'present'> {
  await query(
    `CREATE TABLE IF NOT EXISTS ${SMALL_TABLE} (id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL)`,
  );
  const [[count] = []] = await query(`SELECT count(*) FROM ${SMALL_TABLE}`);
  if (Number(count) === SMALL_ROWS) return 'present';
  await query(`DELETE FROM ${SMALL_TABLE}`);
  await query(
    `INSERT INTO ${SMALL_TABLE} (id, name, amount)
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${SMALL_ROWS})
     SELECT i, 'row ' || i, i * 1.5 FROM n`,
  );
  return 'created';
}
