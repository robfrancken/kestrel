import type { DriverInfo } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

import {
  locksPostgres,
  processListPostgres,
  serverStatusPostgres,
  serverVariablesPostgres,
} from '../activity';
import { postgresCapabilitiesFor } from '../capabilities';
import { cancelPostgres } from '../cancel';
import { ColumnResolver } from '../columns';
import { postgresDialectFor } from '../dialect';
import { mapPostgresError } from '../errors';
import { explainPostgres } from '../explain';
import { PostgresIntrospector } from '../introspector';
import { currentAccountPostgres, principalsPostgres, privilegesPostgres } from '../security';
import { securityCapabilitiesPostgres } from '../security/capabilities';
import { serverInfoOf, type StartupFacts } from '../session';
import type { PostgresProfile, StartupPlan } from './types';

// PostgreSQL's profile (WP 5.6 plan §2.1): the driver as WP 1.1 built it, which the other profiles start from.

// The Postgres driver's info (spec 02 §7.1, WP 1.1 item 1).
export const postgresInfo: DriverInfo = {
  engine: 'postgres',
  displayName: 'PostgreSQL',
  icon: 'postgres',
  defaultPort: 5432,
  fields: [
    { key: 'host', label: 'Host', kind: 'text', required: true, group: 'main', placeholder: 'localhost' },
    { key: 'port', label: 'Port', kind: 'number', required: true, group: 'main', defaultValue: 5432 },
    {
      key: 'database',
      label: 'Database',
      kind: 'text',
      required: false,
      group: 'main',
      placeholder: 'postgres',
    },
    { key: 'user', label: 'User', kind: 'text', required: true, group: 'main' },
    { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
    {
      key: 'options.search_path',
      label: 'Search path',
      kind: 'text',
      required: false,
      group: 'advanced',
      placeholder: 'public',
    },
    {
      key: 'options.timezone',
      label: 'Time zone',
      kind: 'text',
      required: false,
      group: 'advanced',
      help: 'Session time zone. Leave empty to use the server default.',
    },
  ],
  capabilities: {
    schemas: true,
    multipleDatabases: true,
    databaseSwitchInSession: false,
    transactionalDdl: true,
    returning: 'full',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: [
      'database',
      'schema',
      'table',
      'partition',
      'view',
      'materializedView',
      'foreignTable',
      'function',
      'procedure',
      'trigger',
      'sequence',
      'type',
      'index',
    ],
    backup: { kind: 'external', dump: ['pg_dump'], restore: ['pg_restore', 'psql'] },
    identifierMaxLength: 63,
    // WP 5.9: EXPLAIN (FORMAT JSON, VERBOSE, ANALYZE, BUFFERS) exists on every version the driver supports, as do
    // WP 5.10's pg_stat_activity, pg_blocking_pids, pg_locks and the signal functions, and WP 5.11's pg_roles, ACLs
    // and role DDL. `security` here is the oldest supported server's; capabilitiesFor gives the connected one's.
    features: [
      'explainPlan',
      'explainAnalyze',
      'processList',
      'locks',
      'killProcess',
      'serverStatus',
      'serverVariables',
      'principals',
      'privileges',
      'securityDdl',
    ],
    security: securityCapabilitiesPostgres(null),
  },
  urlSchemes: ['postgres', 'postgresql'],
  fileExtensions: [],
};

/** libpq's `options` syntax: backslash-escape spaces and backslashes in each `-c name=value`. */
const startupSetting = (name: string, value: string): string =>
  `-c ${name}=${value.replace(/\\/g, '\\\\').replace(/ /g, '\\ ')}`;

/** The value parsers' DateStyle, IntervalStyle and bytea_output, then the user's search path, time zone and read-only. */
function startup(params: ConnectParams): StartupPlan {
  const options = [
    startupSetting('DateStyle', 'ISO,MDY'),
    startupSetting('IntervalStyle', 'postgres'),
    startupSetting('bytea_output', 'hex'),
  ];
  const searchPath = params.options['search_path'];
  if (searchPath) options.push(startupSetting('search_path', searchPath));
  const timezone = params.options['timezone'];
  if (timezone) options.push(startupSetting('TimeZone', timezone));
  if (params.readOnly) options.push(startupSetting('default_transaction_read_only', 'on'));
  return { options, afterConnect: [], statementTimeoutAtStartup: true };
}

export const postgresProfile: PostgresProfile = {
  id: 'postgres',
  info: postgresInfo,
  capabilitiesFor: postgresCapabilitiesFor,
  startup,
  factsSql: `SELECT pg_backend_pid()::text AS pid, current_setting('server_version') AS version,
              current_setting('server_version_num') AS version_num,
              current_setting('standard_conforming_strings') AS standard_strings,
              current_database() AS database,
              current_setting('scram_iterations', true) AS scram_iterations`,
  // factsSql's row is what StartupFacts describes.
  serverInfo: (facts) => serverInfoOf(facts as unknown as StartupFacts),
  catalogRows: 'json',
  plaintext: 'any',
  introspector: (catalog) => new PostgresIntrospector(catalog),
  columnTypes: (lookup) => new ColumnResolver(lookup),
  mapError: mapPostgresError,
  cancel: cancelPostgres,
  dialect: postgresDialectFor,
  admin: {
    explainPlan: explainPostgres,
    processList: processListPostgres,
    locks: locksPostgres,
    serverStatus: serverStatusPostgres,
    serverVariables: serverVariablesPostgres,
    principals: principalsPostgres,
    currentAccount: currentAccountPostgres,
    privileges: privilegesPostgres,
  },
};
