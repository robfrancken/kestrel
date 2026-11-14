import { suiteError, type ObjectRef } from '@suite/contracts';

// Identifiers and string literals (spec 02 §7.5). Every identifier is quoted, even when it would not need to be.

/**
 * `standard_conforming_strings` as the session reported it; null when the dialect was made without a session, in
 * which case nothing changes: strings with backslashes are always written E'…', which reads the same either way.
 * `'redshift'` (WP 5.6, Q8): Redshift has no E'…', so a string doubles its quotes and its backslashes and ends in the
 * same place whether the server reads backslashes as escapes or not; its TEXT is VARCHAR(256) and its binary hex.
 */
export type StandardStrings = boolean | null | 'redshift';

export const quoteIdentifier = (name: string): string => {
  if (name.includes('\u0000'))
    throw suiteError('INVALID_INPUT', 'An identifier cannot contain a NUL character.');
  return `"${name.replace(/"/g, '""')}"`;
};

/** Postgres has no cross-database references: the database is never part of the name. */
export const qualify = (ref: Pick<ObjectRef, 'schema' | 'name'>): string =>
  ref.schema === null
    ? quoteIdentifier(ref.name)
    : `${quoteIdentifier(ref.schema)}.${quoteIdentifier(ref.name)}`;

export function stringLiteral(value: string, standardStrings: StandardStrings): string {
  if (value.includes('\u0000'))
    throw suiteError('INVALID_INPUT', 'Postgres text cannot contain a NUL character.');
  const quoted = value.replace(/'/g, "''");
  if (standardStrings === 'redshift') return `'${quoted.replace(/\\/g, '\\\\')}'`;
  // A backslash is always written E'\\': the same text then reads the same under either setting, even if the
  // session changes standard_conforming_strings after connecting. `standardStrings` no longer changes the output.
  if (!value.includes('\\')) return `'${quoted}'`;
  return `E'${quoted.replace(/\\/g, '\\\\')}'`;
}

/** Type text and SQL expressions go into statements verbatim; a statement separator or comment in one is refused. */
export function checkFragment(text: string, what: string): string {
  if (/;|--|\/\*/.test(text) || text.includes('\u0000'))
    throw suiteError('INVALID_INPUT', `The ${what} "${text}" contains a statement separator or a comment.`);
  return text;
}
