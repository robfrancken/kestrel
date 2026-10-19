import type { Dialect } from '@suite/driver-api';

import { hasReturning } from '../capabilities';
import type { Flavor } from '../flavor';
import { literal, stringLiteral } from './literals';
import { quoteIdentifier, qualify } from './quote';
import { rowChangesSql } from './row-changes';
import { countSql, selectSql } from './select';
import { structureSql, type StructureContext } from './structure';
import { typeCatalog } from './types';

// The MySQL and MariaDB dialect (spec 02 §7.5, WP 1.2 item 10). `noBackslashEscapes` is the session's
// NO_BACKSLASH_ESCAPES as it last read it (at connect, and after a statement that may change sql_mode); `version` is
// ServerInfo.versionNumber (major × 10000 + minor × 100 + patch).

export interface MysqlDialectOptions {
  flavor: Flavor;
  version: number | null;
  noBackslashEscapes: boolean;
}

export function createMysqlDialect({ flavor, version, noBackslashEscapes }: MysqlDialectOptions): Dialect {
  const lit = (value: Parameters<Dialect['literal']>[0]) => literal(value, noBackslashEscapes);
  const ctx: StructureContext = {
    flavor,
    version,
    str: (value) => stringLiteral(value, noBackslashEscapes),
    lit,
  };
  const canReturn = hasReturning(flavor, version);
  return {
    engine: flavor,
    sqlToolsDialect: flavor,
    formatterLanguage: flavor,
    quoteIdentifier,
    qualify,
    literal: (value) => lit(value),
    select: (q) => selectSql(q, lit),
    count: (q) => countSql(q, lit),
    rowChanges: (input) => rowChangesSql(input, lit, canReturn),
    structure: (op, current) => structureSql(op, current, ctx),
    explain: (sql) => `EXPLAIN ${sql}`,
    typeCatalog: () => typeCatalog(flavor),
  };
}
