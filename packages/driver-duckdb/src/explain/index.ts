import type { DriverDescriptor, DriverSession, IntrospectOptions } from '@suite/driver-api';
import { reportStatement } from '@suite/driver-api';

import { normalizeDuckdb, relationLookup } from './normalize';

// DriverDescriptor.explainPlan on DuckDB (WP 5.4 plan §2.10). EXPLAIN (FORMAT JSON) plans the statement without
// running it; with ANALYZE, DuckDB runs it and profiles each operator, which the core has gated as a run. The core
// has already checked that `sql` is one statement; the session refuses a second one too. Relations come from the
// database's tables and views, by the `database.schema.name` a scan shows.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

/** The EXPLAIN that `explainPlan` sends for `sql`. */
export const explainSql = (sql: string, analyze: boolean): string =>
  `EXPLAIN (${analyze ? 'ANALYZE, ' : ''}FORMAT JSON) ${sql}`;

/** The plan's JSON text: the last cell of EXPLAIN's one row (`explain_key`, `explain_value`). */
async function planText(
  session: DriverSession,
  statement: string,
  opts: { signal: AbortSignal } & IntrospectOptions,
): Promise<string> {
  let text = '';
  await reportStatement(
    opts,
    statement,
    () =>
      session.execute(statement, {
        signal: opts.signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows(batch) {
          const cell = batch[0]?.at(-1);
          if (typeof cell === 'string') text = cell;
          return Promise.resolve();
        },
      }),
    () => (text === '' ? 0 : 1),
  );
  return text;
}

export const explainDuckdb: ExplainPlanFn = async (session, sql, opts) => {
  const text = await planText(session, explainSql(sql, opts.analyze), opts);
  // Only a plan that scans a table needs the tables' refs.
  const objects = text.includes('"Table"')
    ? await session.introspector.objects({ database: null, schema: null }, ['table', 'view'], opts)
    : [];
  return normalizeDuckdb(text, opts.analyze, relationLookup(objects));
};
