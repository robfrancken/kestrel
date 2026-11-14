import type { ConnectParams } from '@suite/driver-api';

import type { PostgresServerInfo } from '#driver-postgres/dialect';
import { postgresProfile } from '../postgres';
import type { PostgresProfile, StartupPlan } from '../types';
import { redshiftDialectFor } from './dialect';
import { explainRedshift } from './explain';
import { redshiftCapabilitiesFor, redshiftInfo } from './info';
import { RedshiftIntrospector } from './introspector';
import { RedshiftTypes } from './types';

// Amazon Redshift's profile (WP 5.6 plan §2.3), a preview until PR 7 checks it against a live cluster. It speaks
// PostgreSQL 8.0's protocol: no settings in the startup packet (whether it takes `options` is unverified), so each is
// set once connected with set_config and bound values; facts from version(); catalog rows as plain text; a fixed type
// table; plans without ANALYZE. Read-only has no session layer: the gate alone decides (readOnlyStatements is null).

/** The value parsers' DateStyle and float digits, then the user's search path, time zone and statement timeout. */
function startup(params: ConnectParams): StartupPlan {
  const afterConnect = [
    { name: 'datestyle', value: 'ISO, MDY' },
    { name: 'extra_float_digits', value: '2' },
  ];
  const searchPath = params.options['search_path'];
  if (searchPath) afterConnect.push({ name: 'search_path', value: searchPath });
  const timezone = params.options['timezone'];
  if (timezone) afterConnect.push({ name: 'timezone', value: timezone });
  if (params.statementTimeoutMs !== null)
    afterConnect.push({ name: 'statement_timeout', value: String(params.statementTimeoutMs) });
  return { options: [], afterConnect, statementTimeoutAtStartup: false };
}

/** `PostgreSQL 8.0.2 on i686-pc-linux-gnu, …, Redshift 1.0.85742` → `Redshift 1.0.85742`, and its build, 85742. */
function serverInfo(facts: Readonly<Record<string, string | null>>): PostgresServerInfo {
  const match = /\bRedshift (\d+)\.(\d+)\.(\d+)/.exec(facts['version'] ?? '');
  return {
    version: match ? `Redshift ${match[1]}.${match[2]}.${match[3]}` : 'Redshift',
    versionNumber: match ? Number(match[3]) : null,
    flavor: 'redshift',
    // Q8: backslashes escape in plain strings until PR 7's check says otherwise.
    standardStrings: false,
    scramIterations: null,
  };
}

export const redshiftProfile: PostgresProfile = {
  id: 'redshift',
  info: redshiftInfo,
  capabilitiesFor: redshiftCapabilitiesFor,
  startup,
  factsSql: 'SELECT pg_backend_pid()::text AS pid, version() AS version, current_database() AS database',
  serverInfo,
  catalogRows: 'plain',
  // Its clusters are reached across networks, and verify TLS by default (review of #450, item 5).
  plaintext: 'loopback',
  introspector: (catalog) => new RedshiftIntrospector(catalog),
  columnTypes: () => new RedshiftTypes(),
  mapError: postgresProfile.mapError,
  // pg_cancel_backend(pid) on an extra session, as Postgres.
  cancel: postgresProfile.cancel,
  dialect: redshiftDialectFor,
  admin: { explainPlan: explainRedshift },
};
