import { suiteError, type ObjectRef } from '@suite/contracts';
import { quoteIdentifier as quoteName } from '@suite/sql-tools';

// DuckDB's quoting (WP 5.4 plan §2.9): `"` around names and `'` around strings, each doubled inside. The dialect,
// the lockdown and the data-file view all use these. Every identifier is quoted, even when it wouldn't need to be.

export function quoteIdentifier(name: string): string {
  if (name.includes('\0')) throw suiteError('INVALID_INPUT', 'A DuckDB name cannot hold a NUL character');
  return quoteName(name, 'duckdb');
}

/** A connection has one database, so a name is qualified by its schema only. */
export const qualify = (ref: Pick<ObjectRef, 'schema' | 'name'>): string =>
  ref.schema === null
    ? quoteIdentifier(ref.name)
    : `${quoteIdentifier(ref.schema)}.${quoteIdentifier(ref.name)}`;

/** A string literal. DuckDB's plain strings take no backslash escapes; a NUL can't be written in one. */
export function stringLiteral(text: string): string {
  if (text.includes('\0')) throw suiteError('INVALID_INPUT', 'A DuckDB string cannot hold a NUL character');
  return `'${text.replaceAll("'", "''")}'`;
}

/** Type text and SQL expressions go into statements verbatim; a statement separator or comment in one is refused. */
export function checkFragment(text: string, what: string): string {
  if (/;|--|\/\*/.test(text) || text.includes('\0'))
    throw suiteError('INVALID_INPUT', `The ${what} "${text}" contains a statement separator or a comment.`);
  return text;
}
