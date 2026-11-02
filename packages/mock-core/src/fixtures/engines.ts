import { suiteError, type CellValue, type EditValue, type EngineId } from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';

import type { ShopColumn } from './shop';

// What differs between the engines the mock imitates: type names, identifier quoting, literals and versions.

export type MockEngine = 'postgres' | 'mysql' | 'mariadb' | 'sqlite';

interface ServerVersion {
  version: string;
  number: number;
}

/**
 * Engines the mock serves on another's data and SQL, with their own server version: libSQL is SQLite over HTTP,
 * DuckDB's, CockroachDB's and Amazon Redshift's SQL come from Postgres's, and ClickHouse's databases without schemas
 * from MySQL's (the mock simulates no engine-specific SQL, WP 5.4 plan §2.13, WP 5.6 plan §2.8, WP 5.5 plan §2.17).
 * SQL Server takes Postgres's, for its schemas (WP 5.3 plan §2.15).
 */
const STAND_INS: Partial<Record<EngineId, ServerVersion & { as: MockEngine }>> = {
  libsql: { as: 'sqlite', version: 'libSQL 3.45.1', number: 3045001 },
  // The externalDrivers scenario's driver from outside {brand} (WP 5.1).
  csv: { as: 'sqlite', version: 'CSV files 0.1.0', number: 100 },
  duckdb: { as: 'postgres', version: 'DuckDB 1.5.6', number: 1005006 },
  cockroachdb: { as: 'postgres', version: 'CockroachDB CCL v25.4.18', number: 250418 },
  redshift: { as: 'postgres', version: 'Redshift 1.0.85742', number: 85742 },
  sqlserver: {
    as: 'postgres',
    version: 'Microsoft SQL Server 2022 (RTM-CU27-GDR1) 16.0.4215.2',
    number: 160042,
  },
  clickhouse: { as: 'mysql', version: '26.8.36.3', number: 260836 },
};

export function asMockEngine(engine: EngineId): MockEngine {
  const standIn = STAND_INS[engine];
  if (standIn) return standIn.as;
  const known = (['postgres', 'mysql', 'mariadb', 'sqlite'] as const).find((e) => e === engine);
  if (known) return known;
  throw suiteError('UNSUPPORTED', `The mock core has no driver for engine "${engine}"`);
}

export const isMysqlFamily = (engine: MockEngine): boolean => engine === 'mysql' || engine === 'mariadb';

export const SERVER_VERSIONS: Record<MockEngine, ServerVersion> = {
  postgres: { version: 'PostgreSQL 17.2', number: 170002 },
  mysql: { version: 'MySQL 8.4.3', number: 80403 },
  mariadb: { version: 'MariaDB 11.8.2', number: 110802 },
  sqlite: { version: 'SQLite 3.50.4', number: 3050004 },
};

/** The server a connection of `engine` reports. */
export const serverVersion = (engine: EngineId): ServerVersion =>
  STAND_INS[engine] ?? SERVER_VERSIONS[asMockEngine(engine)];

export const sqlDialect = (engine: MockEngine): SqlDialect => engine;

const MYSQL_TYPES: Record<string, string> = {
  integer: 'int',
  smallint: 'smallint',
  bigint: 'bigint',
  real: 'float',
  boolean: 'tinyint(1)',
  text: 'text',
  jsonb: 'json',
  json: 'json',
  bytea: 'blob',
  date: 'date',
  time: 'time',
  timestamp: 'datetime',
  timestamptz: 'timestamp',
  interval: 'varchar(64)',
  uuid: 'char(36)',
  'text[]': 'json',
  point: 'point',
};

const SQLITE_TYPES: Record<string, string> = {
  integer: 'INTEGER',
  smallint: 'INTEGER',
  bigint: 'INTEGER',
  real: 'REAL',
  boolean: 'BOOLEAN',
  text: 'TEXT',
  jsonb: 'JSON',
  json: 'JSON',
  bytea: 'BLOB',
  date: 'DATE',
  time: 'TIME',
  timestamp: 'DATETIME',
  timestamptz: 'DATETIME',
  interval: 'TEXT',
  uuid: 'TEXT',
  'text[]': 'JSON',
  point: 'TEXT',
};

/** The column's declared type on `engine`. */
export function typeFor(engine: MockEngine, column: ShopColumn): string {
  if (engine === 'postgres') return column.type;
  const base = column.type.replace(/\(.*\)/, '');
  const params = /\(.*\)/.exec(column.type)?.[0] ?? '';
  if (engine === 'sqlite') {
    if (column.enumValues) return 'TEXT';
    if (base === 'numeric') return `NUMERIC${params}`;
    if (base === 'varchar' || base === 'char') return `${base.toUpperCase()}${params}`;
    return SQLITE_TYPES[base] ?? column.type;
  }
  if (column.enumValues) return `enum(${column.enumValues.map((v) => `'${v}'`).join(',')})`;
  if (base === 'numeric') return `decimal${params}`;
  if (base === 'varchar' || base === 'char') return column.type;
  return MYSQL_TYPES[base] ?? column.type;
}

export function quoteIdentifier(engine: MockEngine, name: string): string {
  return isMysqlFamily(engine) ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`;
}

const quoteString = (engine: MockEngine, text: string): string => {
  const escaped = text.replaceAll("'", "''");
  return isMysqlFamily(engine) ? `'${escaped.replaceAll('\\', '\\\\')}'` : `'${escaped}'`;
};

/** An escaped literal for previews and generated SQL. */
export function literal(engine: MockEngine, value: EditValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean')
    return engine === 'postgres' ? String(value).toUpperCase() : value ? '1' : '0';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return quoteString(engine, value);
  if ('$default' in value) return 'DEFAULT';
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return value.v;
    case 'date':
    case 'time':
    case 'timestamp':
    case 'interval':
    case 'json':
    case 'other':
      return quoteString(engine, value.v);
    case 'array':
      return engine === 'postgres'
        ? `ARRAY[${value.v.map((v) => literal(engine, v)).join(', ')}]`
        : quoteString(engine, JSON.stringify(value.v));
    case 'binary':
      return engine === 'postgres' ? `'\\x${value.hex}'` : `X'${value.hex}'`;
    case 'bytes':
      return quoteString(engine, value.base64);
    case 'large':
      throw suiteError('INVALID_INPUT', 'A preview value cannot be written back; load the full value first');
  }
}

/** A value as plain text, for copy formats and quick filters. */
export function textOf(value: CellValue): string {
  if (value === null) return '';
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return `\\x${value.hex}`;
    case 'bytes':
      return value.base64;
    case 'array':
      return JSON.stringify(value.v);
    case 'large':
      return value.preview;
    default:
      return value.v;
  }
}
