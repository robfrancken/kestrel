import type { DriverCapabilities, DriverInfo } from '@suite/contracts';
import type { DriverDescriptor, ServerInfo } from '@suite/driver-api';
import { explainSqlite } from '@suite/driver-sqlite/family';

import { createLibsqlDialect } from './dialect';
import { cancelLibsql, connectLibsql } from './session';
import { parseLibsqlUrl } from './url';

// The libSQL descriptor (WP 5.7): Turso databases and libSQL servers over Hrana, through the core's egress gate.

/** `RETURNING` arrived in SQLite 3.35.0. */
const RETURNING_SINCE = 3_035_000;

export const libsqlInfo: DriverInfo = {
  engine: 'libsql',
  displayName: 'libSQL / Turso',
  icon: 'libsql',
  defaultPort: 443,
  fields: [
    {
      key: 'host',
      label: 'Host',
      kind: 'text',
      required: true,
      group: 'main',
      placeholder: 'mydb-myorg.turso.io',
      help: 'A Turso database’s host, or a libSQL server’s. Paste a libsql:// URL to fill the form.',
    },
    { key: 'port', label: 'Port', kind: 'number', required: false, group: 'main', defaultValue: 443 },
    {
      key: 'password',
      label: 'Auth token',
      kind: 'password',
      required: false,
      group: 'main',
      help: 'A database token, from `turso db tokens create`. Leave it empty for a server without authentication.',
    },
    {
      key: 'database',
      label: 'Namespace',
      kind: 'text',
      required: false,
      group: 'advanced',
      help: 'Only for a self-hosted libSQL server with namespaces. Leave it empty for Turso.',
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
    // No file to copy; a dump through SQL is later work.
    backup: null,
    identifierMaxLength: 1024,
    // EXPLAIN QUERY PLAN, as SQLite's; no ANALYZE.
    features: ['explainPlan'],
  },
  urlSchemes: ['libsql'],
  fileExtensions: [],
};

/** The defaults in `info`, minus `RETURNING` on SQLite older than 3.35. An unknown version keeps the defaults. */
export function capabilitiesFor(server: ServerInfo): DriverCapabilities {
  const { capabilities } = libsqlInfo;
  if (server.versionNumber !== null && server.versionNumber < RETURNING_SINCE)
    return { ...capabilities, returning: 'none' };
  return capabilities;
}

export const libsqlDescriptor: DriverDescriptor = {
  info: libsqlInfo,
  parseUrl: parseLibsqlUrl,
  createDialect: () => createLibsqlDialect(),
  connect: connectLibsql,
  cancel: (target) => cancelLibsql(target),
  capabilitiesFor,
  explainPlan: async (session, sql, opts) => ({
    ...(await explainSqlite(session, sql, opts)),
    engine: 'libsql',
  }),
};
