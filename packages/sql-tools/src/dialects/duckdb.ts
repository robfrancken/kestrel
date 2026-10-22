import { duckdb } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as postgres } from './postgres';

// DuckDB (WP 5.4): its parser comes from Postgres's, so it starts from the Postgres rules, with what DuckDB 1.5's own
// parser does differently. Its strings, dollar quotes, E'' strings and nested comments are Postgres's.
export const rules: DialectRules = {
  ...postgres,
  dialect: 'duckdb',
  // A semicolon inside parentheses is a syntax error in DuckDB (no psql multi-action rules): each piece is classified.
  parenthesesHoldDelimiter: false,
  // No BEGIN ATOMIC bodies, no COPY … FROM STDIN data lines and no psql meta-commands.
  atomicBodies: false,
  copy: false,
  metaCommands: false,
  // DuckDB has no jsonb `?` operators: a `?` is always a parameter.
  questionMarkOperator: false,
  extraQueryStarts: new Set(['FROM', 'SUMMARIZE', 'PIVOT', 'UNPIVOT']),
  // DuckDB refuses SELECT … INTO ("SELECT INTO not supported!"); UNPIVOT … INTO NAME k VALUE v is a read.
  selectInto: 'none',
  replaceTableDrops: true,
  sideEffectFunctions: new Set(['NEXTVAL', 'SETSEED']),
  setConfig: false,
  // A backslash never escapes in a plain string; no setting changes that.
  settingsDecideBackslash: false,
  // DuckDB's statements that reach files or extensions. The engine refuses them too: external access is off and the
  // configuration locked (WP 5.4 §2.5).
  fileStatements: [
    ['ATTACH'],
    ['COPY'],
    ['EXPORT', 'DATABASE'],
    ['IMPORT', 'DATABASE'],
    ['INSTALL'],
    ['FORCE', 'INSTALL'],
    ['LOAD'],
    ['UPDATE', 'EXTENSIONS'],
  ],
  formatter: duckdb,
};
