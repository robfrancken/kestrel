import { suiteError, type EditValue, type KillMode } from '@suite/contracts';

// Dialect.kill on Postgres (WP 4.1, WP 5.10 plan §2.5, feature killProcess): pg_cancel_backend stops the session's
// statement, pg_terminate_backend ends the session. The core gates this exact statement under the `admin` safety
// origin. The pid is checked to be a positive int4 and written through literal() as an integer, never raw.

/** The largest pid Postgres hands out: its pids are int4. */
const MAX_PID = 2_147_483_647;

export function killSql(
  target: { processId: string; mode: KillMode },
  literal: (value: EditValue) => string,
): string {
  const { processId, mode } = target;
  if (!/^[1-9]\d{0,9}$/.test(processId) || Number(processId) > MAX_PID)
    throw suiteError('INVALID_INPUT', 'A Postgres process id is a whole number from 1 to 2147483647.');
  const signal = mode === 'query' ? 'pg_cancel_backend' : 'pg_terminate_backend';
  return `SELECT ${signal}(${literal({ $t: 'bigint', v: processId })})`;
}
