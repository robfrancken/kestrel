import { suiteError, type CellValue, type ExplainPlan } from '@suite/contracts';
import { reportStatement, type DriverDescriptor, type ServerInfo } from '@suite/driver-api';

import { flavorOf, type Flavor } from '../flavor';
import { normalizeMariadbJson } from './mariadb-json';
import { normalizeMysqlJson } from './mysql-json';
import { normalizeMysqlTree } from './mysql-tree';
import { aliasTables } from './shared';

// DriverDescriptor.explainPlan on MySQL and MariaDB (WP 5.9 plan, Task D2). The core has already checked that `sql`
// is one statement and gated it; the session sends it with multipleStatements off, so the server refuses a second
// statement too. A plan only: EXPLAIN FORMAT=JSON on both. ANALYZE runs the statement: MySQL 8.0.18 and later answer
// EXPLAIN ANALYZE in tree text, MariaDB ANALYZE FORMAT=JSON.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

/** MySQL 8.0.18 added EXPLAIN ANALYZE; 8.0.21 let it name FORMAT=TREE, which a later explain_format can't change. */
const MYSQL_ANALYZE = 80018;
const MYSQL_ANALYZE_FORMAT = 80021;

/** Whether the server can analyse a statement: MariaDB has ANALYZE on every version the driver supports. */
export const canAnalyze = (flavor: Flavor, versionNumber: number | null): boolean =>
  flavor === 'mariadb' || (versionNumber ?? 0) >= MYSQL_ANALYZE;

/** The EXPLAIN that `explainPlan` sends for `sql` on `server`. */
export function explainSql(sql: string, server: ServerInfo, analyze: boolean): string {
  const flavor = flavorOf(server, 'mysql');
  if (!analyze) return `EXPLAIN FORMAT=JSON ${sql}`;
  if (flavor === 'mariadb') return `ANALYZE FORMAT=JSON ${sql}`;
  return (server.versionNumber ?? 0) >= MYSQL_ANALYZE_FORMAT
    ? `EXPLAIN ANALYZE FORMAT=TREE ${sql}`
    : `EXPLAIN ANALYZE ${sql}`;
}

/** EXPLAIN answers one row of one cell: its text, exactly as the server wrote it. */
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
  throw suiteError('INTERNAL', 'The server answered EXPLAIN without a plan');
}

export const explainMysql: ExplainPlanFn = async (session, sql, opts) => {
  const flavor = flavorOf(session.server, 'mysql');
  if (opts.analyze && !canAnalyze(flavor, session.server.versionNumber))
    throw suiteError(
      'UNSUPPORTED',
      'This MySQL version can’t analyse a statement: EXPLAIN ANALYZE needs 8.0.18.',
    );
  const statement = explainSql(sql, session.server, opts.analyze);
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
  if (cells.length !== 1) throw suiteError('INTERNAL', 'The server answered EXPLAIN without a plan');
  const text = planText(cells[0]);
  const aliases = aliasTables(sql, flavor);
  if (flavor === 'mariadb') return normalizeMariadbJson(text, opts.analyze, aliases) satisfies ExplainPlan;
  return opts.analyze ? normalizeMysqlTree(text, aliases) : normalizeMysqlJson(text, aliases);
};
