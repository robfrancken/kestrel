import { suiteError } from '@suite/contracts';
import { quoteIdentifier as quoteName } from '@suite/sql-tools';

// DuckDB's quoting (WP 5.4 plan §2.9): `"` around names and `'` around strings, each doubled inside. The dialect,
// the lockdown and the data-file view all use these.

export const quoteIdentifier = (name: string): string => quoteName(name, 'duckdb');

/** A string literal. DuckDB's plain strings take no backslash escapes; a NUL can't be written in one. */
export function stringLiteral(text: string): string {
  if (text.includes('\0')) throw suiteError('INVALID_INPUT', 'A DuckDB string cannot hold a NUL character');
  return `'${text.replaceAll("'", "''")}'`;
}
