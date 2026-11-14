import type { DriverCapabilities, DriverInfo } from '@suite/contracts';
import type { DriverDescriptor, ServerInfo } from '@suite/driver-api';

import { cancelSqlite } from './cancel';
import { createSqliteDialect } from './dialect';
import { explainSqlite } from './explain';
import { connectSqlite } from './session';
import { parseSqliteUrl } from './url';

// The SQLite descriptor (spec 02 §7.1, WP 1.3 item 1).

/** `RETURNING` arrived in SQLite 3.35.0. */
const RETURNING_SINCE = 3_035_000;

export const sqliteInfo: DriverInfo = {
  engine: 'sqlite',
  displayName: 'SQLite',
  icon: 'sqlite',
  defaultPort: null,
  fields: [
    {
      key: 'file',
      label: 'Database file',
      kind: 'file',
      required: true,
      group: 'main',
      fileMode: 'openOrCreate',
    },
    {
      key: 'options.create',
      label: 'Create the file if it does not exist',
      kind: 'boolean',
      required: false,
      group: 'advanced',
      defaultValue: false,
    },
    {
      key: 'options.foreignKeys',
      label: 'Enforce foreign keys',
      kind: 'boolean',
      required: false,
      group: 'advanced',
      defaultValue: true,
    },
    {
      key: 'options.busyTimeoutMs',
      label: 'Busy timeout (ms)',
      kind: 'number',
      required: false,
      group: 'advanced',
      defaultValue: 5000,
    },
  ],
  capabilities: {
    schemas: false,
    multipleDatabases: false,
    databaseSwitchInSession: false,
    transactionalDdl: true,
    returning: 'full',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: ['table', 'view', 'trigger', 'index'],
    backup: { kind: 'builtin' },
    identifierMaxLength: 1024,
    // EXPLAIN QUERY PLAN on every version; SQLite has no ANALYZE, so no explainAnalyze (WP 5.9).
    features: ['explainPlan'],
  },
  urlSchemes: ['sqlite'],
  fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
};

/** The defaults in `info`, minus `RETURNING` on SQLite older than 3.35. An unknown version keeps the defaults. */
export function capabilitiesFor(server: ServerInfo): DriverCapabilities {
  const { capabilities } = sqliteInfo;
  if (server.versionNumber !== null && server.versionNumber < RETURNING_SINCE)
    return { ...capabilities, returning: 'none' };
  return capabilities;
}

export const sqliteDescriptor: DriverDescriptor = {
  info: sqliteInfo,
  parseUrl: parseSqliteUrl,
  createDialect: () => createSqliteDialect(),
  connect: connectSqlite,
  cancel: cancelSqlite,
  capabilitiesFor,
  explainPlan: explainSqlite,
};
