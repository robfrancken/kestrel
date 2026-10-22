import { suiteError, type EditValue, type KillMode } from '@suite/contracts';

// Dialect.kill on Postgres (WP 4.1, WP 5.10 plan §2.5, feature killProcess): pg_cancel_backend stops the session's
// statement, pg_terminate_backend ends the session. The core gates this exact statement under the `admin` safety
// origin. The pid is checked to be a positive int4 and written through literal() as an integer, never raw.
//
// With the start the core listed (review of #198), the signal goes only to the backend with that pid that started
// then, so a pid the server gave to another session since ends nothing; the statement still answers one row, false
// when no backend matched, as pg_cancel_backend does for a pid that is no longer a backend. The list gives starts to
// the millisecond (activity/processes.ts), so the comparison truncates backend_start the same way. Without a start
// (another role's session, which the account sees without its times), it signals the pid alone.

/** The largest pid Postgres hands out: its pids are int4. */
const MAX_PID = 2_147_483_647;

/** A start as the process list writes it: ISO 8601 in UTC, to the millisecond. */
const LISTED_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function killSql(
  target: { processId: string; mode: KillMode; backendStartedAt?: string | null },
  literal: (value: EditValue) => string,
): string {
  const { processId, mode, backendStartedAt } = target;
  if (!/^[1-9]\d{0,9}$/.test(processId) || Number(processId) > MAX_PID)
    throw suiteError('INVALID_INPUT', 'A Postgres process id is a whole number from 1 to 2147483647.');
  const signal = mode === 'query' ? 'pg_cancel_backend' : 'pg_terminate_backend';
  const pid = literal({ $t: 'bigint', v: processId });
  if (backendStartedAt === undefined || backendStartedAt === null) return `SELECT ${signal}(${pid})`;
  if (!LISTED_START.test(backendStartedAt))
    throw suiteError('INVALID_INPUT', "A session's start is a time as the process list gave it.");
  return (
    `SELECT coalesce((SELECT ${signal}(a.pid) FROM pg_stat_activity a WHERE a.pid = ${pid} ` +
    `AND date_trunc('milliseconds', a.backend_start) = ${literal(backendStartedAt)}::timestamptz), false)`
  );
}
