import { suiteError, type EditValue, type KillMode } from '@suite/contracts';

// Dialect.kill on MySQL and MariaDB (WP 4.1, WP 5.10 plan §2.5 and §2.7, feature killProcess): KILL QUERY stops the
// thread's statement and keeps the connection; KILL CONNECTION ends it. On Amazon RDS and Aurora (K2) the master user
// can't KILL other accounts' threads, so the dialect calls the service's mysql.rds_kill_query and mysql.rds_kill. The
// core gates this exact statement under the `admin` safety origin. The thread id is checked to be a positive unsigned
// 64-bit integer and written through literal(), never raw. KILL can't name a session's start, so `backendStartedAt`
// is ignored: thread ids only grow while the server runs.

/** The largest thread id: CONNECTION_ID() is BIGINT UNSIGNED. */
const MAX_THREAD_ID = 18_446_744_073_709_551_615n;

export function killSql(
  target: { processId: string; mode: KillMode },
  options: { rds: boolean; literal: (value: EditValue) => string },
): string {
  const { processId, mode } = target;
  if (!/^[1-9]\d{0,19}$/.test(processId) || BigInt(processId) > MAX_THREAD_ID)
    throw suiteError('INVALID_INPUT', 'A MySQL thread id is a whole number from 1 to 18446744073709551615.');
  const id = options.literal({ $t: 'bigint', v: processId });
  if (options.rds) return `CALL mysql.${mode === 'query' ? 'rds_kill_query' : 'rds_kill'}(${id})`;
  return `KILL ${mode === 'query' ? 'QUERY' : 'CONNECTION'} ${id}`;
}
