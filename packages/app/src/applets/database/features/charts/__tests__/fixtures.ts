import type { CellKind, ColumnMeta } from '@suite/contracts';

// Result column sets for the chart tests (WP 5.15 plan Task 4.1), with the kinds and type names each built-in driver
// reports: Postgres (types.ts), MySQL and MariaDB (values.ts), SQLite (columns.ts: from the declared type, else the
// first value's storage class).

export const col = (name: string, kind: CellKind, typeName: string = kind): ColumnMeta => ({
  name,
  typeName,
  kind,
  nullable: true,
  source: null,
});

/** Named column sets, each as every engine reports it where the kinds differ. */
export const COLUMN_SETS: Record<string, ColumnMeta[]> = {
  'daily revenue (postgres)': [col('day', 'date'), col('revenue', 'decimal', 'numeric'), col('orders', 'bigint', 'int8')],
  'daily revenue (mysql)': [col('day', 'date', 'DATE'), col('revenue', 'decimal', 'DECIMAL'), col('orders', 'bigint', 'BIGINT')],
  // SQLite: `date(ordered_at)` has no declared type, so its kind is the first value's storage class.
  'daily revenue (sqlite)': [col('day', 'text', 'TEXT'), col('revenue', 'number', 'REAL'), col('orders', 'number', 'INTEGER')],
  'orders (postgres)': [
    col('id', 'number', 'int4'),
    col('customer_id', 'number', 'int4'),
    col('status', 'enum', 'order_status'),
    col('ordered_at', 'timestamp', 'timestamptz'),
    col('shipped_on', 'date'),
    col('total', 'decimal', 'numeric'),
    col('currency', 'text', 'bpchar'),
    col('notes', 'text'),
  ],
  'status counts (postgres)': [col('status', 'text'), col('count', 'bigint', 'int8')],
  'status counts (mysql)': [col('status', 'text', 'VARCHAR'), col('count', 'bigint', 'BIGINT')],
  'status counts (sqlite)': [col('status', 'text', 'TEXT'), col('count', 'number', 'INTEGER')],
  'only a category': [col('country', 'text')],
  'measurements (postgres)': [col('height', 'number', 'float8'), col('weight', 'number', 'float8')],
  'measurements (mysql)': [col('height', 'number', 'DOUBLE'), col('weight', 'number', 'DOUBLE')],
  'one number': [col('count', 'bigint', 'int8')],
  'ids and json only': [col('id', 'number', 'int4'), col('userId', 'number', 'int4'), col('payload', 'json')],
  'uuid and a number': [col('session', 'uuid'), col('duration', 'number', 'float8')],
  'six numbers by day': [
    col('day', 'date'),
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((n) => col(n, 'number', 'int4')),
  ],
  'flag and amount': [col('paid', 'boolean', 'bool'), col('amount', 'decimal', 'numeric')],
};
