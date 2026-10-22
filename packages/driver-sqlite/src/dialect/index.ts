import type { DataTypeSpec } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';
import { rowChanges } from './row-changes';
import { count, select } from './select';
import { structure } from './structure';

// The SQLite dialect (spec 02 §7.5, WP 1.3 item 8). Pure and deterministic: the same input gives the same SQL.

const TYPES: DataTypeSpec[] = [
  { name: 'INTEGER', category: 'numeric', params: 'none', aliases: ['INT', 'BIGINT', 'SMALLINT', 'TINYINT'] },
  { name: 'REAL', category: 'numeric', params: 'none', aliases: ['DOUBLE', 'FLOAT'] },
  { name: 'NUMERIC', category: 'numeric', params: 'none' },
  { name: 'DECIMAL', category: 'numeric', params: 'precisionScale' },
  { name: 'TEXT', category: 'text', params: 'none', aliases: ['CLOB'] },
  { name: 'VARCHAR', category: 'text', params: 'length', defaultLength: 255, aliases: ['CHARACTER VARYING'] },
  { name: 'CHAR', category: 'text', params: 'length', defaultLength: 1 },
  { name: 'BLOB', category: 'binary', params: 'none' },
  { name: 'BOOLEAN', category: 'boolean', params: 'none' },
  { name: 'DATE', category: 'datetime', params: 'none' },
  { name: 'DATETIME', category: 'datetime', params: 'none', aliases: ['TIMESTAMP'] },
  { name: 'TIME', category: 'datetime', params: 'none' },
  { name: 'JSON', category: 'json', params: 'none' },
];

export function createSqliteDialect(): Dialect {
  return {
    engine: 'sqlite',
    sqlToolsDialect: 'sqlite',
    formatterLanguage: 'sqlite',
    quoteIdentifier,
    qualify,
    literal,
    select,
    count,
    rowChanges,
    structure,
    explain: (sql) => `EXPLAIN QUERY PLAN ${sql}`,
    typeCatalog: () => TYPES.map((type) => ({ ...type })),
    parameterStyle: 'questionMark',
  };
}
