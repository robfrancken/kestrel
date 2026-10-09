import type { ObjectRef } from '@suite/contracts';

// Identifiers (spec 02 §7.5, WP 1.3 item 8): always double-quoted, embedded quotes doubled. SQLite has one database
// per session and no schemas, so a reference is just its quoted name.

export const quoteIdentifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export const qualify = (ref: ObjectRef): string => quoteIdentifier(ref.name);
