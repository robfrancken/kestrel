import type { DriverInfo } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { cancelClickhouse } from './cancel';
import { connectClickhouse } from './connect';
import { createClickhouseDialect } from './dialect';
import { parseClickhouseUrl } from './url';

// The ClickHouse driver's info (WP 5.5 plan §2.2, §2.12): ClickHouse 25.3 or later over its HTTP interface, through the
// core's egress gate. No transactions and no row edits: ClickHouse runs updates and deletes later, as mutations. The
// structure editor offers columns, comments and whole objects only.

export const clickhouseInfo: DriverInfo = {
  engine: 'clickhouse',
  displayName: 'ClickHouse',
  icon: 'clickhouse',
  defaultPort: 8443,
  fields: [
    {
      key: 'host',
      label: 'Host',
      kind: 'text',
      required: true,
      group: 'main',
      placeholder: 'localhost',
      help: 'A host name or IP address, such as a ClickHouse Cloud service’s. Paste a clickhouse:// URL to fill the form.',
    },
    {
      key: 'port',
      label: 'Port',
      kind: 'number',
      required: false,
      group: 'main',
      help: 'Empty: 8443 for HTTPS, or 8123 for plain HTTP to this computer. Through an SSH tunnel, enter the server’s HTTP port (8123).',
    },
    { key: 'user', label: 'User', kind: 'text', required: false, group: 'main', placeholder: 'default' },
    { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
    {
      key: 'database',
      label: 'Database',
      kind: 'text',
      required: false,
      group: 'main',
      placeholder: 'default',
    },
    {
      key: 'options.settings',
      label: 'Settings',
      kind: 'text',
      required: false,
      group: 'advanced',
      help: 'ClickHouse settings sent with every request, one name=value per line, such as max_threads=4.',
    },
  ],
  capabilities: {
    schemas: false,
    multipleDatabases: true,
    databaseSwitchInSession: true,
    transactionalDdl: false,
    returning: 'none',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: ['database', 'table', 'view', 'materializedView', 'function'],
    backup: null,
    identifierMaxLength: 255,
    features: [],
    savepoints: false,
    transactions: false,
    rowEdits: false,
    structureChanges: ['addColumn', 'alterColumn', 'dropColumn', 'renameColumn', 'setComment'],
    structureOperations: [
      'createTable',
      'alterTable',
      'dropObject',
      'truncateTable',
      'renameObject',
      'createDatabase',
    ],
    alterColumnParts: ['comment'],
  },
  urlSchemes: ['clickhouse', 'ch'],
  fileExtensions: [],
};

/**
 * The ClickHouse descriptor (spec 02 §7.1). The capabilities don't depend on the version: 25.3, the oldest server
 * connect accepts, has everything the driver uses. No optional feature: plans, activity and principals are later work.
 */
export const clickhouseDescriptor: DriverDescriptor = {
  info: clickhouseInfo,
  parseUrl: parseClickhouseUrl,
  createDialect: () => createClickhouseDialect(),
  connect: connectClickhouse,
  cancel: (target) => cancelClickhouse(target),
  capabilitiesFor: () => clickhouseInfo.capabilities,
};
