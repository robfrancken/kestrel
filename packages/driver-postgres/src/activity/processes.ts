import { PROCESS_QUERY_MAX_BYTES, type ServerProcess } from '@suite/contracts';

import type { Catalog } from '../introspect/catalog';

// DriverDescriptor.processList on Postgres (WP 5.10 plan §2.2): one pg_stat_activity statement. pg_blocking_pids takes
// the lock manager's shared state, so it runs only for sessions waiting on a lock. Times come as ISO 8601 UTC.

/** One row of PROCESSES_SQL, as `asJson` returns it. */
export interface PgActivityRow {
  id: string;
  user: string | null;
  database: string | null;
  client_address: string | null;
  application_name: string | null;
  state: string | null;
  wait_event_type: string | null;
  wait_event: string | null;
  backend_type: string | null;
  query: string | null;
  /** The query's length in bytes, as the server holds it. */
  query_bytes: number | null;
  /** `track_activity_query_size`, in bytes: the server keeps one less of a longer statement. */
  track_size: number | null;
  backend_started_at: string | null;
  query_started_at: string | null;
  /** Milliseconds since the session entered its current state. */
  state_ms: number | null;
  blocked_by: string[];
  own: boolean;
}

const iso = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export const PROCESSES_SQL = `SELECT a.pid::text AS id, a.usename AS user, a.datname AS database,
  host(a.client_addr) AS client_address, nullif(a.application_name, '') AS application_name, a.state,
  a.wait_event_type, a.wait_event, a.backend_type, a.query, octet_length(a.query) AS query_bytes,
  (SELECT setting::int FROM pg_settings WHERE name = 'track_activity_query_size') AS track_size,
  ${iso('a.backend_start')} AS backend_started_at,
  ${iso('a.query_start')} AS query_started_at,
  extract(epoch FROM clock_timestamp() - a.state_change) * 1000 AS state_ms,
  CASE WHEN a.wait_event_type = 'Lock' THEN pg_blocking_pids(a.pid)::text[] ELSE '{}'::text[] END AS blocked_by,
  a.pid = pg_backend_pid() AS own
FROM pg_stat_activity a`;

/** What Postgres shows instead of the query of a role the account may not see. */
const HIDDEN_QUERY = '<insufficient privilege>';

const IN_TRANSACTION = new Set(['idle in transaction', 'idle in transaction (aborted)']);

function stateOf(row: PgActivityRow): ServerProcess['state'] {
  if (row.state === 'active') return row.wait_event_type === 'Lock' ? 'waiting' : 'active';
  if (row.state === 'idle') return 'idle';
  if (row.state !== null && IN_TRANSACTION.has(row.state)) return 'idleInTransaction';
  return 'other';
}

/** `text` cut to at most `maxBytes` in UTF-8, on a code point boundary. */
export function cutUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let cut = '';
  let bytes = 0;
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > maxBytes) break;
    cut += char;
  }
  return cut;
}

export function toServerProcess(row: PgActivityRow): ServerProcess {
  const state = stateOf(row);
  const text = row.query === HIDDEN_QUERY ? null : row.query;
  const query = text === null ? null : cutUtf8(text, PROCESS_QUERY_MAX_BYTES);
  const serverCut = text !== null && row.track_size !== null && (row.query_bytes ?? 0) >= row.track_size - 1;
  const timed = state === 'active' || state === 'waiting' || state === 'idleInTransaction';
  return {
    id: row.id,
    user: row.user,
    database: row.database,
    clientAddress: row.client_address,
    applicationName: row.application_name,
    state,
    query,
    queryTruncated: query !== text || serverCut,
    backendStartedAt: row.backend_started_at,
    queryStartedAt: row.query_started_at,
    durationMs: timed && row.state_ms !== null ? Math.max(0, Math.round(row.state_ms)) : null,
    wait: row.wait_event_type && row.wait_event ? `${row.wait_event_type}: ${row.wait_event}` : null,
    blockedBy: row.blocked_by,
    // Postgres hides the backend type of other roles' sessions too: those are clients.
    background: row.backend_type !== null && row.backend_type !== 'client backend',
    own: row.own,
  };
}

export async function listProcesses(catalog: Catalog): Promise<ServerProcess[]> {
  return (await catalog.rows<PgActivityRow>(PROCESSES_SQL)).map(toServerProcess);
}
