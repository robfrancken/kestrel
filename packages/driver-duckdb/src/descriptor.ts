import type { DriverInfo } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { cancelDuckdb } from './cancel';
import { createDuckdbDialect } from './dialect';
import { explainDuckdb } from './explain';
import { connectDuckdb } from './session';
import { DATA_READERS } from './target';
import { parseDuckdbUrl } from './url';

// The DuckDB driver's description (WP 5.4 plan §2.1, §2.4): one database file per connection, or a data file shown
// as a table, with its dialect (§2.9) and plans (§2.10).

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
    // DuckDB has no SAVEPOINT (its parser refuses it, 1.5): the core never relies on one here.
    savepoints: false,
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

export const duckdbDescriptor: DriverDescriptor = {
  info: duckdbInfo,
  parseUrl: parseDuckdbUrl,
  createDialect: () => createDuckdbDialect(),
  connect: connectDuckdb,
  cancel: cancelDuckdb,
  // DuckDB's features don't depend on its version here: the binding is pinned.
  capabilitiesFor: () => duckdbInfo.capabilities,
  explainPlan: explainDuckdb,
};
