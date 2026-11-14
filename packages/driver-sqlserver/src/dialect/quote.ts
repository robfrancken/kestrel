import { suiteError, type ObjectRef } from '@suite/contracts';
import { quoteIdentifier as quoteName } from '@suite/sql-tools';

// T-SQL's quoting (WP 5.3 plan §2.9): `[name]` with `]` doubled, and `N'text'` with `'` doubled (always N, so text
// outside the database's code page survives). Every identifier is quoted, even when it wouldn't need to be.

export const quoteIdentifier = (name: string): string => quoteName(name, 'sqlserver');

/** `[schema].[name]`, and `[database].[schema].[name]` for a ref that names its database (`[database]..[name]` without a schema). */
export function qualify(ref: Pick<ObjectRef, 'database' | 'schema' | 'name'>): string {
  const name = quoteIdentifier(ref.name);
  const schema = ref.schema === null ? '' : `${quoteIdentifier(ref.schema)}.`;
  if (ref.database === null) return `${schema}${name}`;
  return `${quoteIdentifier(ref.database)}.${schema || '.'}${name}`;
}

export const stringLiteral = (text: string): string => `N'${text.replaceAll("'", "''")}'`;

/** Type text and SQL expressions go into statements verbatim; a statement separator or comment in one is refused. */
export function checkFragment(text: string, what: string): string {
  if (/;|--|\/\*/.test(text) || text.includes('\0'))
    throw suiteError('INVALID_INPUT', `The ${what} "${text}" contains a statement separator or a comment.`);
  return text;
}
