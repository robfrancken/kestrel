import type { CellValue } from '@suite/contracts';

// What the introspector's modules share (WP 5.3 plan §2.13): a catalog row, the query runner, and readers for
// tedious's values. Catalog queries read one database: `sys.` on the session's own, `[db].sys.` on another. They use
// only catalog views, never functions that answer for the session's database (OBJECT_ID, SCHEMA_NAME,
// OBJECT_DEFINITION), so the same query reads any database.

export type Row = Record<string, unknown>;
/** Runs a catalog query with `?` placeholders bound to `params`; rows are keyed by column name. */
export type Run = (sql: string, params: readonly CellValue[]) => Promise<Row[]>;

/** A query fragment and the values its placeholders take, in order. */
export interface Filter {
  sql: string;
  params: CellValue[];
}

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const number = (value: unknown): number | null => {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
export const flag = (value: unknown): boolean => value === true || value === 1;

/**
 * Objects matching one schema and name, or every table and view in one schema (or all schemas): `o` is the object
 * and `s` its schema in the query using it.
 */
export function objectFilter(target: { schema: string | null; name?: string }, o = 'o', s = 's'): Filter {
  const parts: string[] = [];
  const params: CellValue[] = [];
  if (target.schema !== null) {
    parts.push(`${s}.name = ?`);
    params.push(target.schema);
  }
  if (target.name !== undefined) {
    parts.push(`${o}.name = ?`);
    params.push(target.name);
  } else parts.push(`${o}.is_ms_shipped = 0`);
  parts.push(`${o}.type IN ('U', 'V')`);
  return { sql: parts.join(' AND '), params };
}
