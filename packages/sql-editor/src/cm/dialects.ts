import { MariaSQL, MSSQL, MySQL, PostgreSQL, SQLite, SQLDialect, StandardSQL } from '@codemirror/lang-sql';
import { Facet } from '@codemirror/state';
import type { SqlDialect } from '@suite/sql-tools';

/**
 * WP 5.5: ClickHouse's SQL as CodeMirror reads it: `#` and `//` line comments, backtick- and double-quoted names,
 * backslash escapes in strings, `$$…$$` and `$tag$…$tag$` heredocs, and its own clauses and types. Highlighting only:
 * CodeMirror also reads `#x` as a comment, where sql-tools (which decides statements and safety) reads an error.
 */
const ClickHouse = SQLDialect.define({
  keywords: `${StandardSQL.spec.keywords ?? ''} array prewhere final sample settings format engine partition ttl codec materialized alias ilike global any asof semi anti limit offset with totals cube rollup optimize system kill attach detach exchange`,
  types: `${StandardSQL.spec.types ?? ''} int8 int16 int32 int64 int128 int256 uint8 uint16 uint32 uint64 uint128 uint256 float32 float64 decimal32 decimal64 decimal128 decimal256 string fixedstring uuid date32 datetime datetime64 enum8 enum16 array tuple map nullable lowcardinality nested json ipv4 ipv6 bool`,
  hashComments: true,
  slashComments: true,
  backslashEscapes: true,
  doubleDollarQuotedStrings: true,
  identifierQuotes: '`"',
});

// WP 1.10 item 2: the CodeMirror dialect for each of our dialect ids.
const DIALECTS: Record<SqlDialect, SQLDialect> = {
  postgres: PostgreSQL,
  mysql: MySQL,
  mariadb: MariaSQL,
  sqlite: SQLite,
  generic: StandardSQL,
  // WP 5.4: DuckDB's SQL is closest to Postgres's.
  duckdb: PostgreSQL,
  sqlserver: MSSQL,
  // WP 5.6: CockroachDB and Amazon Redshift write Postgres's SQL, with additions.
  cockroachdb: PostgreSQL,
  redshift: PostgreSQL,
  clickhouse: ClickHouse,
};

export const dialectFor = (dialect: SqlDialect): SQLDialect => DIALECTS[dialect];

/** The editor's dialect id, for the extensions that call sql-tools (current statement, run, completion). */
export const sqlDialect = Facet.define<SqlDialect, SqlDialect>({
  combine: (values) => values[0] ?? 'generic',
});
