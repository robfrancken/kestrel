import type { ObjectRef } from '@suite/contracts';

// Identifiers (WP 1.2 item 10): backticks, with backticks doubled. MySQL has databases, not schemas.

export const quoteIdentifier = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

/** `db`.`name`, or `name` when the ref has no database (the session's current one). */
export const qualify = (ref: Pick<ObjectRef, 'database' | 'name'>): string =>
  ref.database ? `${quoteIdentifier(ref.database)}.${quoteIdentifier(ref.name)}` : quoteIdentifier(ref.name);
