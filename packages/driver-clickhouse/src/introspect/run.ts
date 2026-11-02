import { reportStatement, type IntrospectOptions } from '@suite/driver-api';

// How the introspection reaches the server (WP 5.5 plan §2.14): `ClickhouseSession.run`, a stateless read at `readonly
// = 2` with `{name:String}` parameters, each statement reported to `opts.onStatement` with its placeholders.

export type Row = Record<string, unknown>;

export interface CatalogSource {
  run(sql: string, params?: Record<string, string>): Promise<Row[]>;
  /** The session's current database, for a scope that names none. */
  readonly state: { readonly database: string };
}

export type Catalog = (
  sql: string,
  params: Record<string, string>,
  opts?: IntrospectOptions,
) => Promise<Row[]>;

export const catalogOf =
  (source: CatalogSource): Catalog =>
  (sql, params, opts) =>
    reportStatement(
      opts,
      sql,
      () => source.run(sql, params),
      (rows) => rows.length,
    );

export const text = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
  return JSON.stringify(value) ?? '';
};

/** A count the server sends as text (UInt64) or a number; null for NULL. */
export const count = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** `View` and `MaterializedView` engines; everything else is a table. */
export const kindOfEngine = (engine: string): 'table' | 'view' | 'materializedView' =>
  engine === 'MaterializedView'
    ? 'materializedView'
    : engine === 'View' || engine.endsWith('View')
      ? 'view'
      : 'table';
