import { suiteError, type CellValue, type ExplainPlan } from '@suite/contracts';
import { reportStatement, type DriverDescriptor } from '@suite/driver-api';

import { normalizePg } from './normalize';

// DriverDescriptor.explainPlan on Postgres (WP 5.9 plan, Task D1). The core has already checked that `sql` is one
// statement and gated it; the session's execute sends it through the extended protocol (Parse), where the server
// refuses a second statement too. VERBOSE gives each relation its schema. Only ANALYZE runs the statement.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

/** The EXPLAIN that `explainPlan` sends for `sql`. */
export function explainSql(sql: string, analyze: boolean): string {
  return `EXPLAIN (FORMAT JSON, VERBOSE${analyze ? ', ANALYZE, BUFFERS' : ''}) ${sql}`;
}

/** EXPLAIN (FORMAT JSON) answers one row of one json cell: its text, exactly as the server wrote it. */
function planText(cell: CellValue | undefined): string {
  if (typeof cell === 'string') return cell;
  if (
    typeof cell === 'object' &&
    cell !== null &&
    '$t' in cell &&
    cell.$t === 'json' &&
    typeof cell.v === 'string'
  )
    return cell.v;
  throw suiteError('INTERNAL', 'Postgres answered EXPLAIN without a plan');
}

export const explainPostgres: ExplainPlanFn = async (session, sql, opts) => {
  const statement = explainSql(sql, opts.analyze);
  const cells: CellValue[] = [];
  await reportStatement(
    opts,
    statement,
    () =>
      session.execute(statement, {
        signal: opts.signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows(rows) {
          for (const row of rows) cells.push(row[0] ?? null);
          return Promise.resolve();
        },
      }),
    () => cells.length,
  );
  if (cells.length !== 1) throw suiteError('INTERNAL', 'Postgres answered EXPLAIN without a plan');
  return normalizePg(planText(cells[0]), opts.analyze) satisfies ExplainPlan;
};
