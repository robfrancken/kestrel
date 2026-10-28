import type { DriverInfo } from '@suite/contracts';

import { DEFAULT_PORT } from './url';

// The SQL Server driver's description (WP 5.3 plan §2.2). The core's TLS and SSH sections show because the driver has
// a default port. `capabilitiesFor` (PR 4) adjusts the capabilities per server: Azure SQL Database can't switch
// databases in a session.

export const sqlserverInfo: DriverInfo = {
  engine: 'sqlserver',
  displayName: 'SQL Server',
  icon: 'sqlserver',
  defaultPort: DEFAULT_PORT,
  fields: [
    {
      key: 'host',
      label: 'Host',
      kind: 'text',
      required: true,
      group: 'main',
      placeholder: 'localhost',
      help: 'A host name or IP address. For a named instance, use its port: SQL Server Configuration Manager shows it.',
    },
    {
      key: 'port',
      label: 'Port',
      kind: 'number',
      required: false,
      group: 'main',
      defaultValue: DEFAULT_PORT,
    },
    { key: 'user', label: 'User', kind: 'text', required: true, group: 'main' },
    { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
    {
      key: 'database',
      label: 'Database',
      kind: 'text',
      required: false,
      group: 'main',
      placeholder: 'master',
    },
    {
      key: 'options.strictEncryption',
      label: 'Strict encryption (TDS 8.0)',
      kind: 'boolean',
      required: false,
      group: 'advanced',
      defaultValue: false,
      help:
        "TLS before anything else, as SQL Server 2022's Force Strict Encryption requires. Needs TLS mode verify-ca " +
        'or verify-full.',
    },
  ],
  capabilities: {
    schemas: true,
    multipleDatabases: true,
    databaseSwitchInSession: true,
    transactionalDdl: true,
    returning: 'full',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: [
      'database',
      'schema',
      'table',
      'view',
      'function',
      'procedure',
      'trigger',
      'sequence',
      'type',
      'index',
    ],
    backup: null,
    identifierMaxLength: 128,
    features: ['explainPlan', 'explainAnalyze'],
  },
  urlSchemes: ['sqlserver', 'mssql'],
  fileExtensions: [],
};
