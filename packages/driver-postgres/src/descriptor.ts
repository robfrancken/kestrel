import { ftError, type DriverInfo } from '@freetable/contracts';
import type { DriverDescriptor } from '@freetable/driver-api';

// WP 0.2 stub: real `info` (spec 02 §2.2, 00 §3, WP 1.1 item 1); everything else rejects UNSUPPORTED until WP 1.1.

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet (WP 1.1)`);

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
  },
  urlSchemes: ['postgres', 'postgresql'],
  fileExtensions: [],
};

export const postgresDescriptor: DriverDescriptor = {
  info: postgresInfo,
  parseUrl: () => {
    throw notYet('Reading Postgres URLs');
  },
  createDialect: () => {
    throw notYet('The Postgres dialect');
  },
  connect: () => Promise.reject(notYet('Connecting to Postgres')),
  cancel: () => Promise.reject(notYet('Cancelling Postgres queries')),
  capabilitiesFor: () => {
    throw notYet('Postgres server capabilities');
  },
};
