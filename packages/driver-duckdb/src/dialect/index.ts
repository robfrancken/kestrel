import type { Dialect } from '@suite/driver-api';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';
import { rowChangesSql } from './row-changes';
import { countSql, selectSql } from './select';
import { structureSql } from './structure';
import { DUCKDB_TYPES } from './types';

// The DuckDB Dialect (spec 02 §7.5, WP 5.4 plan §2.9). Pure and deterministic: the same input gives byte-identical
// SQL. DuckDB binds `$1, $2, …`, so the core never inlines a parameter.

export function createDuckdbDialect(): Dialect {
  return {
    engine: 'duckdb',
    sqlToolsDialect: 'duckdb',
    formatterLanguage: 'duckdb',
    quoteIdentifier,
    qualify,
    literal,
    select: selectSql,
    count: countSql,
    rowChanges: rowChangesSql,
    structure: structureSql,
    explain: (sql) => `EXPLAIN ${sql}`,
    typeCatalog: () => DUCKDB_TYPES.map((type) => structuredClone(type)),
    parameterStyle: 'dollarNumber',
  };
}
