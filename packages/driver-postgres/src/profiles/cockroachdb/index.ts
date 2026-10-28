import { suiteError } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { ColumnResolver } from '#driver-postgres/columns';
import type { PostgresServerInfo } from '#driver-postgres/dialect';
import { PostgresSession } from '#driver-postgres/session';
import { postgresProfile } from '../postgres';
import type { PostgresProfile } from '../types';
import { processListCockroach, serverVariablesCockroach } from './activity';
import { cockroachdbDialectFor } from './dialect';
import { mapCockroachError } from './errors';
import { explainCockroach } from './explain';
import { cockroachdbCapabilitiesFor, cockroachdbInfo } from './info';
import { CockroachIntrospector } from './introspector';

// CockroachDB's profile (WP 5.6 plan §2.2): Postgres's connection and startup settings, which CockroachDB takes in
// the startup packet, with its own facts, catalogs, cancel, dialect, plans and server activity.

/** `CockroachDB CCL v25.4.18 (aarch64-…)` → the name and version, and 250418. */
function serverInfo(facts: Readonly<Record<string, string | null>>): PostgresServerInfo {
  const crdb = facts['crdb_version'] ?? '';
  const match = /\bv(\d+)\.(\d+)\.(\d+)/.exec(crdb);
  return {
    version: crdb.replace(/\s*\(.*$/s, '').trim() || `CockroachDB ${facts['version'] ?? ''}`.trim(),
    versionNumber: match ? Number(match[1]) * 10_000 + Number(match[2]) * 100 + Number(match[3]) : null,
    flavor: 'cockroachdb',
    // standard_conforming_strings is always on in CockroachDB.
    standardStrings: true,
    scramIterations: null,
  };
}

/**
 * CockroachDB has no pg_cancel_backend: the protocol's CancelRequest (22.1 and later) stops what the session runs,
 * through the session's socket factory. It runs no SQL.
 */
const cancelCockroach: DriverDescriptor['cancel'] = async (target) => {
  if (!(target instanceof PostgresSession))
    throw suiteError('INTERNAL', 'The Postgres driver was handed a session it did not open');
  await target.cancelByProtocol();
};

export const cockroachdbProfile: PostgresProfile = {
  id: 'cockroachdb',
  info: cockroachdbInfo,
  capabilitiesFor: cockroachdbCapabilitiesFor,
  startup: postgresProfile.startup,
  // The session id is the backend: process ids are session ids (activity.ts), and pg_backend_pid() is only the
  // cancel key. scram_iterations doesn't exist, so it is NULL.
  factsSql: `SELECT current_setting('session_id') AS pid, current_setting('server_version') AS version,
              current_setting('server_version_num') AS version_num,
              current_setting('standard_conforming_strings') AS standard_strings,
              current_database() AS database,
              current_setting('scram_iterations', true) AS scram_iterations,
              current_setting('crdb_version') AS crdb_version`,
  serverInfo,
  catalogRows: 'json',
  plaintext: 'any',
  introspector: (catalog) => new CockroachIntrospector(catalog),
  columnTypes: (lookup) => new ColumnResolver(lookup),
  mapError: mapCockroachError,
  cancel: cancelCockroach,
  dialect: cockroachdbDialectFor,
  admin: {
    explainPlan: explainCockroach,
    processList: processListCockroach,
    serverVariables: serverVariablesCockroach,
  },
};
