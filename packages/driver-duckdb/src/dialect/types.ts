import type { DataTypeSpec } from '@suite/contracts';

// Dialect.typeCatalog (spec 02 §7.5, WP 5.4 plan §2.9): DuckDB's built-in types for the type picker, the nested ones
// as templates to edit (`INTEGER[]`, `STRUCT(…)`, `MAP(…)`).

const t = (
  name: string,
  category: DataTypeSpec['category'],
  params: DataTypeSpec['params'] = 'none',
  extra: Partial<DataTypeSpec> = {},
): DataTypeSpec => ({ name, category, params, ...extra });

export const DUCKDB_TYPES: readonly DataTypeSpec[] = [
  t('TINYINT', 'numeric', 'none', { aliases: ['INT1'] }),
  t('SMALLINT', 'numeric', 'none', { aliases: ['INT2'] }),
  t('INTEGER', 'numeric', 'none', { aliases: ['INT', 'INT4'] }),
  t('BIGINT', 'numeric', 'none', { aliases: ['INT8'] }),
  t('HUGEINT', 'numeric', 'none', { aliases: ['INT128'] }),
  t('UTINYINT', 'numeric'),
  t('USMALLINT', 'numeric'),
  t('UINTEGER', 'numeric'),
  t('UBIGINT', 'numeric'),
  t('UHUGEINT', 'numeric'),
  t('DECIMAL', 'numeric', 'precisionScale', { aliases: ['NUMERIC'] }),
  t('FLOAT', 'numeric', 'none', { aliases: ['REAL', 'FLOAT4'] }),
  t('DOUBLE', 'numeric', 'none', { aliases: ['FLOAT8'] }),
  t('VARCHAR', 'text', 'none', { aliases: ['TEXT', 'STRING'] }),
  t('BOOLEAN', 'boolean', 'none', { aliases: ['BOOL'] }),
  t('DATE', 'datetime'),
  t('TIME', 'datetime'),
  t('TIMETZ', 'datetime', 'none', { aliases: ['TIME WITH TIME ZONE'] }),
  t('TIMESTAMP', 'datetime', 'none', { aliases: ['DATETIME'] }),
  t('TIMESTAMPTZ', 'datetime', 'none', { aliases: ['TIMESTAMP WITH TIME ZONE'] }),
  t('TIMESTAMP_S', 'datetime'),
  t('TIMESTAMP_MS', 'datetime'),
  t('TIMESTAMP_NS', 'datetime'),
  t('INTERVAL', 'datetime'),
  t('UUID', 'uuid'),
  t('JSON', 'json'),
  t('BLOB', 'binary', 'none', { aliases: ['BYTEA', 'BINARY', 'VARBINARY'] }),
  t('BIT', 'binary', 'none', { aliases: ['BITSTRING'] }),
  t('INTEGER[]', 'array'),
  t('VARCHAR[]', 'array'),
  t('STRUCT(name VARCHAR, value INTEGER)', 'other'),
  t('MAP(VARCHAR, INTEGER)', 'other'),
  t('UNION(num INTEGER, text VARCHAR)', 'other'),
];
