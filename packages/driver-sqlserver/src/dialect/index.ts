import type { Dialect } from '@suite/driver-api';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';
import { rowChangesSql } from './row-changes';
import { countSql, selectSql } from './select';
import { structureSql } from './structure';
import { SQLSERVER_TYPES } from './types';

// The T-SQL Dialect (spec 02 §7.5, WP 5.3 plan §2.9). Pure and deterministic: the same input gives byte-identical
// SQL. `EXPLAIN <batch>` is the plan-only form the session runs under SHOWPLAN_XML (session.ts); the core's `?`
// placeholders become sp_executesql parameters (bind.ts).

export { DEFAULT_CONSTRAINT_INFO } from './structure';

export function createSqlserverDialect(): Dialect {
  return {
    engine: 'sqlserver',
    sqlToolsDialect: 'sqlserver',
    formatterLanguage: 'transactsql',
    quoteIdentifier,
    qualify,
    literal,
    select: selectSql,
    count: countSql,
    rowChanges: rowChangesSql,
    structure: structureSql,
    explain: (sql) => `EXPLAIN ${sql}`,
    typeCatalog: () => SQLSERVER_TYPES.map((type) => structuredClone(type)),
    parameterStyle: 'questionMark',
  };
}
