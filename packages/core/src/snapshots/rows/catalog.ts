import { suiteError, type EngineId } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

// What a rows snapshot reads, per engine (capture and snapshot design §10.3, WP 13.19b): the database's tables with
// their primary keys from the catalog, fresh each time (a step's migration may have changed them), then each keyed
// table's rows ordered by its key in byte order, which compareKeys follows (values.ts): numbers by value; text, and
// every other type by its text, in code points (Postgres `::text COLLATE "C"`, MySQL and MariaDB `CAST(… AS BINARY)`,
// SQLite `COLLATE BINARY`), so no case-insensitive or language collation reorders it. A keyless table gets its count.
// Names go through quoteIdentifier and values through literal(); every statement is a read the gate checks (take.ts).

export type RowsEngine = 'sqlite' | 'postgres' | 'mysql' | 'mariadb';

export interface RowsTable {
  schema: string | null;
  name: string;
  /** The primary key's columns in key order, each with whether it orders by value; null for a keyless table. */
  key: { column: string; numeric: boolean; type: string }[] | null;
}

type Quoting = Pick<Dialect, 'quoteIdentifier' | 'literal'>;

const ROWS_ENGINES: readonly string[] = ['sqlite', 'postgres', 'mysql', 'mariadb'] satisfies RowsEngine[];

export function rowsEngine(engine: EngineId): RowsEngine {
  if (ROWS_ENGINES.includes(engine)) return engine as RowsEngine;
  throw suiteError('UNSUPPORTED', `Step diffs aren’t available for ${engine} databases`);
}

const MYSQL_NUMERIC = new Set([
  'tinyint',
  'smallint',
  'mediumint',
  'int',
  'integer',
  'bigint',
  'decimal',
  'numeric',
  'float',
  'double',
  'real',
  'year',
]);

/**
 * The catalog read: one row per key column of each table (schema, table, column, whether it orders by value, its
 * type), and one row with no column for a keyless table, in table and key order.
 */
export function catalogSql(engine: RowsEngine, dialect: Quoting, database: string): string {
  switch (engine) {
    case 'postgres':
      return [
        "SELECT n.nspname, c.relname, a.attname, t.typcategory = 'N', format_type(a.atttypid, a.atttypmod)",
        'FROM pg_catalog.pg_class c',
        'JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace',
        'LEFT JOIN pg_catalog.pg_index i ON i.indrelid = c.oid AND i.indisprimary',
        'LEFT JOIN LATERAL unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord) ON true',
        'LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum',
        'LEFT JOIN pg_catalog.pg_type t ON t.oid = a.atttypid',
        "WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition",
        "AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'",
        'ORDER BY n.nspname, c.relname, k.ord',
      ].join(' ');
    case 'mysql':
    case 'mariadb':
      return [
        'SELECT NULL, t.TABLE_NAME, k.COLUMN_NAME, c.DATA_TYPE, c.COLUMN_TYPE',
        'FROM information_schema.TABLES t',
        'LEFT JOIN information_schema.KEY_COLUMN_USAGE k',
        "ON k.TABLE_SCHEMA = t.TABLE_SCHEMA AND k.TABLE_NAME = t.TABLE_NAME AND k.CONSTRAINT_NAME = 'PRIMARY'",
        'LEFT JOIN information_schema.COLUMNS c',
        'ON c.TABLE_SCHEMA = k.TABLE_SCHEMA AND c.TABLE_NAME = k.TABLE_NAME AND c.COLUMN_NAME = k.COLUMN_NAME',
        `WHERE t.TABLE_SCHEMA = ${dialect.literal(database)} AND t.TABLE_TYPE = 'BASE TABLE'`,
        'ORDER BY t.TABLE_NAME, k.ORDINAL_POSITION',
      ].join(' ');
    case 'sqlite':
      // SQLite orders a column's numbers by value whatever its collation, and COLLATE BINARY covers its text.
      return [
        'SELECT NULL, m.name, p.name, NULL, p.type',
        'FROM sqlite_master m LEFT JOIN pragma_table_info(m.name) p ON p.pk > 0',
        "WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
        'ORDER BY m.name, p.pk',
      ].join(' ');
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The catalog read's rows as tables, in its order. */
export function tablesOf(engine: RowsEngine, rows: readonly unknown[][]): RowsTable[] {
  const tables: RowsTable[] = [];
  for (const [schema, name, column, numeric, type] of rows) {
    const tableName = text(name);
    if (tableName === null) continue;
    const last = tables.at(-1);
    const table =
      last && last.schema === text(schema) && last.name === tableName
        ? last
        : (tables[tables.push({ schema: text(schema), name: tableName, key: null }) - 1] as RowsTable);
    const keyColumn = text(column);
    if (keyColumn === null) continue;
    const byValue =
      engine === 'mysql' || engine === 'mariadb'
        ? MYSQL_NUMERIC.has(String(numeric).toLowerCase())
        : numeric === true || numeric === 1;
    (table.key ??= []).push({ column: keyColumn, numeric: byValue, type: text(type) ?? '' });
  }
  return tables;
}

function qualified(engine: RowsEngine, dialect: Quoting, database: string, table: RowsTable): string {
  const name = dialect.quoteIdentifier(table.name);
  if (engine === 'sqlite') return name;
  const scope = engine === 'postgres' ? (table.schema ?? 'public') : database;
  return `${dialect.quoteIdentifier(scope)}.${name}`;
}

/** A keyed table's rows in byte order of its key. */
export function selectSql(engine: RowsEngine, dialect: Quoting, database: string, table: RowsTable): string {
  const order = (table.key ?? []).map(({ column, numeric }) => {
    const name = dialect.quoteIdentifier(column);
    if (engine === 'sqlite') return `${name} COLLATE BINARY`;
    if (numeric) return name;
    return engine === 'postgres' ? `${name}::text COLLATE "C"` : `CAST(${name} AS BINARY)`;
  });
  return `SELECT * FROM ${qualified(engine, dialect, database, table)} ORDER BY ${order.join(', ')}`;
}

/** No rows, only the columns: whether a table named like a session table is one. */
export const columnsSql = (
  engine: RowsEngine,
  dialect: Quoting,
  database: string,
  table: RowsTable,
): string => `SELECT * FROM ${qualified(engine, dialect, database, table)} WHERE 1 = 0`;

export const countSql = (engine: RowsEngine, dialect: Quoting, database: string, table: RowsTable): string =>
  `SELECT count(*) FROM ${qualified(engine, dialect, database, table)}`;
