import { withBrand } from '@suite/brand';
import type { DriverCapabilities, DriverInfo } from '@suite/contracts';

import type { Scenario } from './scenarios';
import { MARIADB_SECURITY, MYSQL_SECURITY, POSTGRES_SECURITY } from './security';

// The drivers the mock reports from drivers.list. A copy of the descriptors' `info` in packages/driver-* (the mock
// runs in a browser and can't import them). The drivers contract test compares the two.

const postgresInfo: DriverInfo = {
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
    // As the Postgres driver declares them (WP 5.9, WP 5.10, and from WP 5.11 PR 2 the users features).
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
    security: POSTGRES_SECURITY,
  },
  urlSchemes: ['postgres', 'postgresql'],
  fileExtensions: [],
};

/** Postgres's connection fields with another default port and database placeholder. */
const postgresFieldsOn = (port: number, database: string): DriverInfo['fields'] =>
  postgresInfo.fields.map((field) => {
    if (field.key === 'port') return { ...field, defaultValue: port };
    if (field.key === 'database') return { ...field, placeholder: database };
    return field;
  });

// Hand copies of @suite/driver-postgres's CockroachDB and Amazon Redshift infos (WP 5.6 plan §2.8), profiles of its
// Postgres driver. Amazon Redshift is a preview, not checked against a live cluster until WP 5.6 PR 7.
const cockroachdbInfo: DriverInfo = {
  engine: 'cockroachdb',
  displayName: 'CockroachDB',
  icon: 'cockroachdb',
  defaultPort: 26257,
  fields: postgresFieldsOn(26257, 'defaultdb'),
  capabilities: {
    schemas: true,
    multipleDatabases: true,
    databaseSwitchInSession: false,
    transactionalDdl: false,
    returning: 'full',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: postgresInfo.capabilities.objectKinds.filter(
      (kind) => kind !== 'partition' && kind !== 'foreignTable',
    ),
    backup: null,
    identifierMaxLength: 63,
    features: ['explainPlan', 'explainAnalyze', 'processList', 'killProcess', 'serverVariables'],
    savepoints: true,
  },
  urlSchemes: ['cockroachdb'],
  fileExtensions: [],
};

const redshiftInfo: DriverInfo = {
  engine: 'redshift',
  displayName: 'Amazon Redshift',
  icon: 'redshift',
  defaultPort: 5439,
  fields: postgresFieldsOn(5439, 'dev'),
  capabilities: {
    schemas: true,
    multipleDatabases: true,
    databaseSwitchInSession: false,
    transactionalDdl: false,
    returning: 'none',
    cancel: true,
    explain: true,
    columnReorder: false,
    objectKinds: ['database', 'schema', 'table', 'view', 'materializedView', 'function', 'procedure'],
    backup: null,
    identifierMaxLength: 127,
    features: ['explainPlan'],
    savepoints: false,
  },
  urlSchemes: ['redshift'],
  fileExtensions: [],
};

const fields: DriverInfo['fields'] = [
  { key: 'host', label: 'Host', kind: 'text', required: true, group: 'main', placeholder: 'localhost' },
  { key: 'port', label: 'Port', kind: 'number', required: true, group: 'main', defaultValue: 3306 },
  { key: 'database', label: 'Database', kind: 'text', required: false, group: 'main' },
  { key: 'user', label: 'User', kind: 'text', required: true, group: 'main' },
  { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
  {
    key: 'socketPath',
    label: 'Socket path',
    kind: 'file',
    required: false,
    group: 'advanced',
    fileMode: 'open',
    help: 'Connect through a local Unix socket instead of host and port.',
  },
  {
    key: 'options.charset',
    label: 'Character set',
    kind: 'text',
    required: false,
    group: 'advanced',
    defaultValue: 'utf8mb4',
  },
  {
    key: 'options.allowPublicKeyRetrieval',
    label: 'Allow public key retrieval',
    kind: 'boolean',
    required: false,
    group: 'advanced',
    defaultValue: false,
    help: 'Needed for caching_sha2_password logins without TLS.',
  },
];

const capabilities = (flavor: 'mysql' | 'mariadb'): DriverCapabilities => ({
  schemas: false,
  multipleDatabases: true,
  databaseSwitchInSession: true,
  transactionalDdl: false,
  returning: flavor === 'mariadb' ? 'insertDelete' : 'none',
  cancel: true,
  explain: true,
  columnReorder: true,
  objectKinds:
    flavor === 'mariadb'
      ? ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'sequence', 'index']
      : ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'index'],
  backup:
    flavor === 'mariadb'
      ? { kind: 'external', dump: ['mariadb-dump', 'mysqldump'], restore: ['mariadb', 'mysql'] }
      : { kind: 'external', dump: ['mysqldump'], restore: ['mysql'] },
  identifierMaxLength: 64,
  // The users features are as the MySQL driver declares them from WP 5.11 PR 3.
  features: ['explainPlan', 'explainAnalyze', 'principals', 'privileges', 'securityDdl'],
  security: flavor === 'mariadb' ? MARIADB_SECURITY : MYSQL_SECURITY,
});

const mysqlInfo: DriverInfo = {
  engine: 'mysql',
  displayName: 'MySQL',
  icon: 'mysql',
  defaultPort: 3306,
  fields,
  capabilities: capabilities('mysql'),
  urlSchemes: ['mysql'],
  fileExtensions: [],
};

const mariadbInfo: DriverInfo = {
  engine: 'mariadb',
  displayName: 'MariaDB',
  icon: 'mariadb',
  defaultPort: 3306,
  fields,
  capabilities: capabilities('mariadb'),
  urlSchemes: ['mariadb'],
  fileExtensions: [],
};

const sqliteInfo: DriverInfo = {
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
    // No EXPLAIN ANALYZE in SQLite (runtime/explain.ts).
    features: ['explainPlan'],
  },
  urlSchemes: ['sqlite'],
  fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
};

// A hand copy of @suite/driver-libsql's info (mock-core imports no driver), so drivers.list agrees on both targets.
const libsqlInfo: DriverInfo = {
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
  capabilities: { ...sqliteInfo.capabilities, backup: null },
  urlSchemes: ['libsql'],
  fileExtensions: [],
};

// A hand copy of @suite/driver-duckdb's info (mock-core imports no driver), so drivers.list agrees on both targets.
const duckdbInfo: DriverInfo = {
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
  fileExtensions: ['duckdb', 'ddb', 'parquet', 'csv', 'tsv', 'json', 'jsonl', 'ndjson'],
};

// A hand copy of @suite/driver-clickhouse's info (mock-core imports no driver), so drivers.list agrees on both targets.
const clickhouseInfo: DriverInfo = {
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

// A hand copy of @suite/driver-sqlserver's info (WP 5.3 plan §2.15), so drivers.list agrees on both targets.
const sqlserverInfo: DriverInfo = {
  engine: 'sqlserver',
  displayName: 'SQL Server',
  icon: 'sqlserver',
  defaultPort: 1433,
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
    { key: 'port', label: 'Port', kind: 'number', required: false, group: 'main', defaultValue: 1433 },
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

/** In the order the core's registry lists them (by driver file name). */
export const DRIVERS: readonly DriverInfo[] = [
  clickhouseInfo,
  cockroachdbInfo,
  duckdbInfo,
  libsqlInfo,
  mysqlInfo,
  mariadbInfo,
  postgresInfo,
  redshiftInfo,
  sqliteInfo,
  sqlserverInfo,
];

/**
 * Drivers from outside {brand} (WP 5.1), listed in the `externalDrivers` scenario: CSV files, served by the mock's
 * SQLite engine, and one that speaks a newer protocol, so it is listed but can't be connected.
 */
export const EXTERNAL_DRIVERS: readonly DriverInfo[] = [
  {
    engine: 'csv',
    displayName: 'CSV files',
    icon: 'csv',
    defaultPort: null,
    fields: [
      {
        key: 'file',
        label: 'Folder',
        kind: 'file',
        required: true,
        group: 'main',
        help: 'A folder of .csv files, one table each.',
      },
    ],
    capabilities: {
      schemas: false,
      multipleDatabases: false,
      databaseSwitchInSession: false,
      transactionalDdl: false,
      returning: 'none',
      cancel: true,
      explain: false,
      columnReorder: false,
      objectKinds: ['table'],
      backup: null,
      identifierMaxLength: 128,
      features: [],
    },
    urlSchemes: [],
    fileExtensions: [],
    external: { driverId: 'csv-files', version: '0.1.0' },
  },
  {
    engine: 'legacy-x',
    displayName: 'Legacy X',
    icon: 'legacy-x',
    defaultPort: 7000,
    fields: [
      { key: 'host', label: 'Host', kind: 'text', required: true, group: 'main' },
      { key: 'port', label: 'Port', kind: 'number', required: false, group: 'main', defaultValue: 7000 },
    ],
    capabilities: {
      schemas: false,
      multipleDatabases: false,
      databaseSwitchInSession: false,
      transactionalDdl: false,
      returning: 'none',
      cancel: false,
      explain: false,
      columnReorder: false,
      objectKinds: ['table'],
      backup: null,
      identifierMaxLength: 64,
    },
    urlSchemes: [],
    fileExtensions: [],
    external: { driverId: 'legacy-x', version: '2.0.0' },
    unavailable: {
      reason: 'protocol',
      message: withBrand('This driver speaks protocol 2.0; this version of {brand} speaks 1.0.'),
    },
  },
];

/** The drivers `scenario` lists: the built-in ones, and with `externalDrivers` the ones from outside {brand}. */
export function driversFor(scenario: Pick<Scenario, 'externalDrivers'>): readonly DriverInfo[] {
  return scenario.externalDrivers === true ? [...DRIVERS, ...EXTERNAL_DRIVERS] : DRIVERS;
}

export function driverInfo(engine: string, drivers: readonly DriverInfo[] = DRIVERS): DriverInfo | undefined {
  return drivers.find((d) => d.engine === engine);
}
