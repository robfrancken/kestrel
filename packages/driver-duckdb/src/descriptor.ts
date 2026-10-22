import type { DriverInfo } from '@suite/contracts';

import { DATA_READERS } from './target';

// The DuckDB driver's description (WP 5.4 plan §2.1, §2.4): one database file per connection, or a data file shown
// as a table. WP 5.4 PR 4 completes the descriptor with the dialect and plans.

export const duckdbInfo: DriverInfo = {
  engine: 'duckdb',
  displayName: 'DuckDB',
  icon: 'duckdb',
  defaultPort: null,
  fields: [
    {
      key: 'file',
      label: 'Database or data file',
      kind: 'file',
      required: true,
      group: 'main',
      placeholder: ':memory:',
      help: 'A .duckdb database, or a Parquet, CSV or JSON file to open as a table',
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
  ],
  capabilities: {
    schemas: true,
    multipleDatabases: false,
    databaseSwitchInSession: false,
    transactionalDdl: true,
    returning: 'full',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: ['schema', 'table', 'view', 'index', 'sequence', 'type'],
    backup: null,
    identifierMaxLength: 1024,
    features: ['explainPlan', 'explainAnalyze'],
  },
  urlSchemes: ['duckdb'],
  fileExtensions: ['duckdb', 'ddb', ...Object.keys(DATA_READERS)],
};
