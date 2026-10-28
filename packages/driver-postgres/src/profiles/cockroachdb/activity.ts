import { PROCESS_QUERY_MAX_BYTES, type ServerProcess, type ServerVariable } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { catalogOf } from '#driver-postgres/activity';
import { cutUtf8 } from '#driver-postgres/activity/processes';
import type { Catalog } from '#driver-postgres/introspect/catalog';

// CockroachDB's server activity (WP 5.6 plan §2.2, Task 4.3). pg_stat_activity is empty there, so the sessions come
// from crdb_internal.cluster_sessions, with each one's running query from cluster_queries; both are readable with
// allow_unsafe_internals off. A process is a session, and its id is the session's 32-digit hex id, which is also the
// session's backendId (current_setting('session_id')), never reused. The SQL names only columns 24.3 already has.
// Times come as the server's JSON timestamps and are written as ISO 8601 in UTC here.

export const COCKROACH_ACTIVITY_SQL = {
  /** One row per open session; DISTINCT ON keeps one running query per session. */
  SESSIONS: `SELECT DISTINCT ON (s.session_id) s.session_id AS id, s.user_name AS "user", q.database,
  s.client_address, nullif(s.application_name, '') AS application_name, q.query,
  s.kv_txn IS NOT NULL AS in_transaction, s.session_start AS backend_started_at, q.start AS query_started_at,
  extract(epoch FROM clock_timestamp() - q.start::TIMESTAMPTZ) * 1000 AS query_ms,
  s.session_id = current_setting('session_id') AS own
FROM crdb_internal.cluster_sessions s
LEFT JOIN crdb_internal.cluster_queries q ON q.session_id = s.session_id
WHERE s.status <> 'CLOSED'
ORDER BY s.session_id, q.start`,
  /** The session's settings: CockroachDB's pg_settings has no sources or descriptions. */
  VARIABLES: `SELECT name, setting AS value FROM pg_catalog.pg_settings ORDER BY name`,
};

export interface CockroachSessionRow {
  id: string;
  user: string | null;
  database: string | null;
  client_address: string | null;
  application_name: string | null;
  /** The running query; null for an idle session. */
  query: string | null;
  in_transaction: boolean;
  backend_started_at: string | null;
  query_started_at: string | null;
  /** Milliseconds since the running query started. */
  query_ms: number | null;
  own: boolean;
}

/** A server timestamp as ISO 8601 in UTC, to the millisecond; null for one that doesn't read as a time. */
function iso(text: string | null): string | null {
  const time = text === null ? Number.NaN : Date.parse(text);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function toServerProcess(row: CockroachSessionRow): ServerProcess {
  const state = row.query !== null ? 'active' : row.in_transaction ? 'idleInTransaction' : 'idle';
  const query = row.query === null ? null : cutUtf8(row.query, PROCESS_QUERY_MAX_BYTES);
  return {
    id: row.id,
    user: row.user,
    database: row.database,
    clientAddress: row.client_address,
    applicationName: row.application_name,
    state,
    query,
    queryTruncated: query !== row.query,
    backendStartedAt: iso(row.backend_started_at),
    queryStartedAt: iso(row.query_started_at),
    durationMs: state === 'active' && row.query_ms !== null ? Math.max(0, Math.round(row.query_ms)) : null,
    wait: null,
    blockedBy: [],
    background: false,
    own: row.own,
  };
}

export async function listCockroachSessions(catalog: Catalog): Promise<ServerProcess[]> {
  return (await catalog.rows<CockroachSessionRow>(COCKROACH_ACTIVITY_SQL.SESSIONS)).map(toServerProcess);
}

/** The session's settings; CockroachDB keeps no status counters a session can read. */
export async function cockroachServerVariables(
  catalog: Catalog,
  kind: 'variables' | 'status',
): Promise<ServerVariable[]> {
  if (kind === 'status') return [];
  return (await catalog.rows<{ name: string; value: string }>(COCKROACH_ACTIVITY_SQL.VARIABLES)).map(
    ({ name, value }) => ({ name, value, source: null, pendingRestart: null, description: null }),
  );
}

type Descriptor = Required<Pick<DriverDescriptor, 'processList' | 'serverVariables'>>;

export const processListCockroach: Descriptor['processList'] = (session, opts) =>
  listCockroachSessions(catalogOf(session, opts));

export const serverVariablesCockroach: Descriptor['serverVariables'] = (session, kind, opts) =>
  cockroachServerVariables(catalogOf(session, opts), kind);
