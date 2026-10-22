import { duckdb } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as postgres } from './postgres';

// DuckDB (WP 5.4): its parser comes from Postgres's, so it starts from the Postgres rules. WP 5.4 PR 2 adds what
// DuckDB does differently (FROM-first queries, the statements that reach files and extensions).
export const rules: DialectRules = {
  ...postgres,
  dialect: 'duckdb',
  // DuckDB has no jsonb `?` operators: a `?` is always a parameter.
  questionMarkOperator: false,
  formatter: duckdb,
};
