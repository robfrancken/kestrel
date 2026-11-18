import { suiteError, type CellValue } from '@suite/contracts';
import {
  reportStatement,
  type DriverDescriptor,
  type DriverSession,
  type IntrospectOptions,
} from '@suite/driver-api';

import { commandOf } from '../execute';
import { aliasTables, normalizeSqlite, planRows, relationLookup, scansTable } from './normalize';

// DriverDescriptor.explainPlan on SQLite (WP 5.9 plan, Task D3). EXPLAIN QUERY PLAN describes the statement without
// running it, and SQLite has no ANALYZE. The core has already checked that `sql` is one statement and gated it; the
// worker prepares it with better-sqlite3, which refuses a second statement too. Relations come from the database's
// tables and views; SCAN and SEARCH lines show an alias where the statement gave one, which the statement's own
// sources (sql-tools' resolveSources) turn back into its table.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

/** The EXPLAIN that `explainPlan` sends for `sql`. */
export const explainSql = (sql: string): string => `EXPLAIN QUERY PLAN ${sql}`;

/** The rows of `EXPLAIN QUERY PLAN <sql>` as the session returns them, reported to `opts.onStatement`. */
export async function queryPlanCells(
  session: DriverSession,
  sql: string,
  opts: { signal: AbortSignal } & IntrospectOptions,
): Promise<CellValue[][]> {
  const statement = explainSql(sql);
  const rows: CellValue[][] = [];
  await reportStatement(
    opts,
    statement,
    () =>
      session.execute(statement, {
        signal: opts.signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows(batch) {
          rows.push(...batch);
          return Promise.resolve();
        },
      }),
    () => rows.length,
  );
  return rows;
}

export const explainSqlite: ExplainPlanFn = async (session, sql, opts) => {
  if (opts.analyze) throw suiteError('UNSUPPORTED', 'SQLite plans statements without running them.');
  // SQLite applies a PRAGMA's setting while it prepares the statement (sqlite.org/pragma.html), so explaining one
  // would change the session without running anything the gate judged as a run.
  if (commandOf(sql) === 'PRAGMA')
    throw suiteError('UNSUPPORTED', 'SQLite applies a PRAGMA as it prepares it, so it cannot be explained.');
  const rows = planRows(await queryPlanCells(session, sql, opts));
  const objects = rows.some((row) => scansTable(row.detail))
    ? await session.introspector.objects({ database: null, schema: null }, ['table', 'view'], opts)
    : [];
  return normalizeSqlite(rows, relationLookup(objects, aliasTables(sql)));
};
