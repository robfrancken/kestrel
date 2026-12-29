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
  // CockroachDB's forms in the Postgres rules read DuckDB's SQL wrongly: its b'…' is a bit string without escapes, and
  // `[1, 2]` is a list.
  bytesLiterals: false,
  statementSources: false,
  // The spaces DuckDB 1.5's parser replaces before reading (checked one by one); other non-ASCII characters stay in
  // names, as in Postgres.
  extraSpaces:
    '\u00a0\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u202f\u205f\u3000\ufeff',
  strictExplain: true,
  extraQueryStarts: new Set(['FROM', 'SUMMARIZE', 'PIVOT', 'UNPIVOT']),
  // DuckDB refuses SELECT … INTO ("SELECT INTO not supported!"); UNPIVOT … INTO NAME k VALUE v is a read.
  selectInto: 'none',
  replaceTableDrops: true,
  // INSERT OR REPLACE updates the row it conflicts with (ON CONFLICT DO UPDATE): it deletes nothing.
  replaceDeletes: false,
  // Functions that change the session or the instance, which a query may call. Table functions too: their effect
  // reaches every connection on the instance (`enable_peg_parser()` switches the parser).
  sideEffectFunctions: new Set([
    'NEXTVAL',
    'SETSEED',
    'CHECKPOINT',
    'FORCE_CHECKPOINT',
    'ENABLE_LOGGING',
    'DISABLE_LOGGING',
    'ENABLE_PEG_PARSER',
    'DISABLE_PEG_PARSER',
    'ENABLE_PROFILING',
    'DISABLE_PROFILING',
    'TRUNCATE_DUCKDB_LOGS',
  ]),
  setConfig: false,
  // A backslash never escapes in a plain string; no setting changes that.
  settingsDecideBackslash: false,
  // DuckDB's statements that reach files or extensions, also behind EXPLAIN and PREPARE … AS. The engine refuses them
  // too: external access is off and the configuration locked (WP 5.4 §2.5).
  fileStatements: [
    ['ATTACH'],
    ['COPY'],
    ['EXPORT', 'DATABASE'],
    ['IMPORT', 'DATABASE'],
    ['INSTALL'],
    ['FORCE', 'INSTALL'],
    ['LOAD'],
    ['UPDATE', 'EXTENSIONS'],
    // The pragma forms of IMPORT DATABASE and COPY FROM DATABASE.
    ['PRAGMA', 'IMPORT_DATABASE'],
    ['PRAGMA', 'COPY_DATABASE'],
  ],
  formatter: duckdb,
};
