import type { TypeCast } from 'mysql2';

// The connection's typeCast (WP 1.2 item 2): every cell comes back as its raw text-protocol bytes, or null. values.ts
// maps them with the full column metadata (charset, flags), which mysql2's typeCast field doesn't carry.

export const rawTypeCast: Exclude<TypeCast, boolean> = (field) => field.buffer();
