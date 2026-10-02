import { ftError, type DriverInfo } from '@freetable/contracts';
import type { DriverDescriptor } from '@freetable/driver-api';

// WP 0.2 stub: real `info` (spec 02 §2.2, 00 §3, WP 1.3 item 1); everything else rejects UNSUPPORTED until WP 1.3.

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet (WP 1.3)`);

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
  },
  urlSchemes: ['sqlite'],
  fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
};

export const sqliteDescriptor: DriverDescriptor = {
  info: sqliteInfo,
  parseUrl: () => {
    throw notYet('Reading SQLite URLs');
  },
  createDialect: () => {
    throw notYet('The SQLite dialect');
  },
  connect: () => Promise.reject(notYet('Opening SQLite files')),
  cancel: () => Promise.reject(notYet('Cancelling SQLite queries')),
  capabilitiesFor: () => {
    throw notYet('SQLite capabilities');
  },
};
