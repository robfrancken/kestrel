import type { ObjectRef } from '@suite/contracts';
import { quoteIdentifier as quoteName } from '@suite/sql-tools';

// ClickHouse names (WP 5.5 plan §2.13): backticks, with a backtick doubled and a backslash escaped, as sql-tools'
// clickhouse rules read them back. A table is always written with its database: a session's current database is the
// driver's own state, and generated SQL never depends on it.

export const quoteIdentifier = (name: string): string => quoteName(name, 'clickhouse');

export const qualify = (ref: Pick<ObjectRef, 'database' | 'name'>): string =>
  ref.database === null
    ? quoteIdentifier(ref.name)
    : `${quoteIdentifier(ref.database)}.${quoteIdentifier(ref.name)}`;

/** A string literal: `\` and `'` escaped with a backslash, NUL as `\0`. */
export const stringLiteral = (text: string): string =>
  `'${text.replace(/[\\'\0]/g, (char) => (char === '\0' ? '\\0' : `\\${char}`))}'`;
