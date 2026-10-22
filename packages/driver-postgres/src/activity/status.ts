import { suiteError, type ServerStatus } from '@suite/contracts';

import type { Catalog } from '../introspect/catalog';

// DriverDescriptor.serverStatus on Postgres (WP 5.10 plan §2.2, §2.7): one statement. Client sessions against
// max_connections, recovery and replay lag, SSL of this session, installed extensions, and (K1) whether the account
// sees other roles' sessions only in part: without pg_read_all_stats, their query, client and times are hidden.

/** The one row of STATUS_SQL, as `asJson` returns it. */
export interface PgStatusRow {
  version: string;
  uptime_seconds: number | null;
  current: number;
  max: number | null;
  in_recovery: boolean;
  lag_seconds: number | null;
  standbys: number;
  ssl: boolean | null;
  extensions: string[];
  limited: boolean;
}

export const STATUS_SQL = `SELECT current_setting('server_version') AS version,
  floor(extract(epoch FROM now() - pg_postmaster_start_time()))::bigint AS uptime_seconds,
  (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' OR backend_type IS NULL) AS current,
  current_setting('max_connections')::int AS max,
  pg_is_in_recovery() AS in_recovery,
  CASE WHEN pg_is_in_recovery() THEN extract(epoch FROM now() - pg_last_xact_replay_timestamp()) END AS lag_seconds,
  (SELECT count(*) FROM pg_stat_replication) AS standbys,
  (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl,
  (SELECT coalesce(array_agg(extname::text ORDER BY extname), '{}') FROM pg_extension WHERE extname <> 'plpgsql')
    AS extensions,
  NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
    AND NOT pg_has_role('pg_read_all_stats', 'USAGE') AS limited`;

/** The privilege that shows other roles' sessions in full. */
const SEE_ALL = 'pg_read_all_stats';

export function toServerStatus(row: PgStatusRow): ServerStatus {
  const replica: ServerStatus['replica'] = row.in_recovery
    ? { role: 'replica', lagSeconds: row.lag_seconds === null ? null : Math.max(0, row.lag_seconds) }
    : row.standbys > 0
      ? { role: 'primary', lagSeconds: null }
      : null;
  return {
    version: `PostgreSQL ${row.version}`,
    uptimeSeconds: row.uptime_seconds,
    connections: { current: row.current, max: row.max },
    replica,
    ssl: row.ssl,
    features: row.extensions,
    limitedBy: row.limited ? SEE_ALL : null,
  };
}

export async function serverStatus(catalog: Catalog): Promise<ServerStatus> {
  const [row] = await catalog.rows<PgStatusRow>(STATUS_SQL);
  if (!row) throw suiteError('INTERNAL', 'Postgres answered the status query without a row');
  return toServerStatus(row);
}
