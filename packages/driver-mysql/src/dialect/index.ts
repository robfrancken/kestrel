import type { Dialect } from '@suite/driver-api';

import { hasReturning } from '../capabilities';
import type { Flavor } from '../flavor';
import { literal, stringLiteral } from './literals';
import { quoteIdentifier, qualify } from './quote';
import { securityMysql } from '../security/ddl';
import { rowChangesSql } from './row-changes';
import { countSql, selectSql } from './select';
import { structureSql, type StructureContext } from './structure';
import { typeCatalog } from './types';

// The MySQL and MariaDB dialect (spec 02 §7.5, WP 1.2 item 10). `noBackslashEscapes` is the session's
// NO_BACKSLASH_ESCAPES as it last read it (at connect, and after a statement that may change sql_mode), or null when
// there is no session to read it from: the dialect then writes values that read the same under every sql_mode, for SQL
// text that leaves the session it was written for (ROB-100). `version` is ServerInfo.versionNumber (major × 10000 +
// minor × 100 + patch).

export interface MysqlDialectOptions {
  flavor: Flavor;
  version: number | null;
  noBackslashEscapes: boolean | null;
  /** WP 5.11: `@@partial_revokes` as the session read it at connect; null or absent when unknown. */
  partialRevokes?: boolean | null;
  /** WP 5.11: whether the session's sql_mode has NO_AUTO_CREATE_USER; null or absent when unknown. */
  noAutoCreateUser?: boolean | null;
}

export function createMysqlDialect({
  flavor,
  version,
  noBackslashEscapes,
  partialRevokes = null,
  noAutoCreateUser = null,
}: MysqlDialectOptions): Dialect {
  const lit = (value: Parameters<Dialect['literal']>[0]) => literal(value, noBackslashEscapes);
  const ctx: StructureContext = {
    flavor,
    version,
    // A comment or an ENUM value takes a quoted string, never hex. For no session it is escaped, which still
    // reads as one string under NO_BACKSLASH_ESCAPES (its quotes are doubled), only with each backslash doubled.
    str: (value) => stringLiteral(value, noBackslashEscapes ?? false),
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
    security: (op) => securityMysql(op, { flavor, version, str: ctx.str, partialRevokes, noAutoCreateUser }),
    parameterStyle: 'questionMark',
  };
}
