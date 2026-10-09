import type { QueryParam, QueryRow } from '../worker/protocol';

/** Runs a catalog query in the session's worker. */
export type Run = (sql: string, params?: QueryParam[]) => Promise<QueryRow[]>;

/** A catalog cell as text: catalog values are strings, numbers or NULL. */
export const text = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'bigint'
      ? String(value)
      : '';
export const int = (value: unknown): number => Number(value ?? 0);
