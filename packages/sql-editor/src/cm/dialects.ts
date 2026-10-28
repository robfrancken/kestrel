import {
  MariaSQL,
  MSSQL,
  MySQL,
  PostgreSQL,
  SQLite,
  StandardSQL,
  type SQLDialect,
} from '@codemirror/lang-sql';
import { Facet } from '@codemirror/state';
import type { SqlDialect } from '@suite/sql-tools';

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
};

export const dialectFor = (dialect: SqlDialect): SQLDialect => DIALECTS[dialect];

/** The editor's dialect id, for the extensions that call sql-tools (current statement, run, completion). */
export const sqlDialect = Facet.define<SqlDialect, SqlDialect>({
  combine: (values) => values[0] ?? 'generic',
});
