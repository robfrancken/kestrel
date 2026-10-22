import type { DriverInfo } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { postgresCapabilitiesFor } from './capabilities';
import { cancelPostgres } from './cancel';
import { connectPostgres } from './connect';
import { postgresDialectFor } from './dialect';
import {
  locksPostgres,
  processListPostgres,
  serverStatusPostgres,
  serverVariablesPostgres,
} from './activity';
import { explainPostgres } from './explain';
import { currentAccountPostgres, principalsPostgres, privilegesPostgres } from './security';
import { securityCapabilitiesPostgres } from './security/capabilities';
import { parsePostgresUrl } from './url';

// The Postgres driver descriptor (spec 02 §7.1, WP 1.1 item 1).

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

export const postgresDescriptor: DriverDescriptor = {
  info: postgresInfo,
  parseUrl: parsePostgresUrl,
  createDialect: postgresDialectFor,
  connect: connectPostgres,
  cancel: cancelPostgres,
  capabilitiesFor: postgresCapabilitiesFor,
  explainPlan: explainPostgres,
  processList: processListPostgres,
  locks: locksPostgres,
  serverStatus: serverStatusPostgres,
  serverVariables: serverVariablesPostgres,
  principals: principalsPostgres,
  currentAccount: currentAccountPostgres,
  privileges: privilegesPostgres,
};
