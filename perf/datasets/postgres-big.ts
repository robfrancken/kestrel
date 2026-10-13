import type { QueryFn } from './types.ts';

// The 1,000,000 × 10 Postgres table for PERF-4 and PERF-8 (WP 3.3 item 2), shaped like the 2.5a export test's
// `big`. Generated server-side with generate_series in one statement, created only when missing and never dropped
// by default: it takes a while to build. The benchmarks reach it through the app's core client.

export const BIG_TABLE = 'suite_perf_big';
export const BIG_ROWS = 1_000_000;

const CREATE_BIG_SQL = `CREATE TABLE ${BIG_TABLE} AS SELECT g AS id, g * 2 AS c2, g::text AS c3, md5(g::text) AS c4,
  g % 7 AS c5, DATE '2026-01-01' + (g % 365) AS c6, (g * 1.5)::numeric(12,2) AS c7, g % 2 = 0 AS c8,
  'row ' || g AS c9, CASE WHEN g % 10 = 0 THEN NULL ELSE 'note ' || (g % 1000) END AS c10
  FROM generate_series(1, ${BIG_ROWS}) AS g`;

/**
 * Creates `suite_perf_big` in the connection's database unless it is there with every row. A table with any other row
 * count is a leftover from an older shape and is rebuilt. CREATE TABLE … AS is atomic, so a crash never leaves a
 * half-filled table behind.
 */
export async function ensurePostgresBig(query: QueryFn): Promise<'created' | 'present'> {
  const [[present] = []] = await query(`SELECT to_regclass('public.${BIG_TABLE}') IS NOT NULL`);
  if (present === true) {
    const [[count] = []] = await query(`SELECT count(*) FROM ${BIG_TABLE}`);
    if (Number(count) === BIG_ROWS) return 'present';
    await query(`DROP TABLE ${BIG_TABLE}`);
  }
  await query(CREATE_BIG_SQL);
  await query(`ALTER TABLE ${BIG_TABLE} ADD PRIMARY KEY (id)`);
  await query(`ANALYZE ${BIG_TABLE}`);
  return 'created';
}

const WIDE_COLUMNS = [
  'g',
  'g * 2',
  'g::text',
  'md5(g::text)',
  'g % 7',
  "DATE '2026-01-01' + (g % 365)",
  '(g * 1.5)::numeric(12,2)',
  'g % 2 = 0',
  "'row ' || g",
  "CASE WHEN g % 10 = 0 THEN NULL ELSE 'note ' || (g % 1000) END",
  'g * 3',
  '(g % 1000)::text',
  "repeat('x', (g % 20) + 1)",
  'g::float8 / 7',
  'g % 3 = 0',
  "'item-' || (g % 5000)",
  'g % 100000',
  "TIMESTAMP '2026-01-01' + g * INTERVAL '1 second'",
  '(g % 50)::smallint',
  "'tail ' || g",
];

/** The 1,000,000 × 20 result for PERF-3, PERF-5, PERF-6 and PERF-7: computed by the server, no table needed. */
export const WIDE_RESULT_SQL = `SELECT ${WIDE_COLUMNS.map((expression, i) => `${expression} AS c${i + 1}`).join(', ')}
FROM generate_series(1, ${BIG_ROWS}) AS g`;
