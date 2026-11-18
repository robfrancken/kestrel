import { suiteError, type ObjectKind, type ObjectRef } from '@suite/contracts';
import { reportStatement, type IntrospectOptions } from '@suite/driver-api';

// Shared helpers for the pg_catalog queries (WP 1.1 item 7). The session's type parsers hand back raw text, so each
// catalog query returns its rows as one `json_agg` value: booleans, arrays and numbers keep their JSON types.

export interface Catalog {
  /**
   * The rows of `sql`, which runs wrapped in `asJson`, so each row is a plain object. Values that may exceed 2^53
   * must be cast to text in the query.
   */
  rows<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /** The database the session is connected to. */
  database: string;
  /** `standard_conforming_strings` at connect time. */
  standardStrings: boolean;
}

/**
 * `catalog`, reporting each query to `opts.onStatement` when there is one (SQL-12), as written: without its `asJson`
 * wrapper. The introspector and the server activity methods share it.
 */
export function reportingCatalog(catalog: Catalog, opts?: IntrospectOptions): Catalog {
  if (!opts?.onStatement) return catalog;
  return {
    ...catalog,
    rows: <T>(sql: string, params?: unknown[]) =>
      reportStatement(
        opts,
        sql,
        () => catalog.rows<T>(sql, params),
        (rows) => rows.length,
      ),
  };
}

/** Wraps a query so that its whole result comes back as one JSON array. */
export const asJson = (sql: string): string =>
  `SELECT coalesce(json_agg(q), '[]'::json)::text AS rows FROM (${sql}) q`;

/** Schemas the explorer never shows. */
export const HIDDEN_SCHEMAS = `n.nspname !~ '^pg_(toast|temp)'`;

export const SYSTEM_SCHEMAS = ['pg_catalog', 'information_schema'];

export const isSystemSchema = (name: string): boolean => SYSTEM_SCHEMAS.includes(name);

export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export const qualifiedName = (schema: string | null, name: string): string =>
  schema === null ? quoteIdent(name) : `${quoteIdent(schema)}.${quoteIdent(name)}`;

/** A string literal for generated DDL, escaped for the session's `standard_conforming_strings`. */
export function stringLiteral(value: string, standardStrings: boolean): string {
  const quoted = value.replace(/'/g, "''");
  void standardStrings; // E'' reads the same under either setting (see dialect/quote.ts).
  if (!value.includes('\\')) return `'${quoted}'`;
  return `E'${quoted.replace(/\\/g, '\\\\')}'`;
}

/** Sessions are bound to one database: a ref or scope naming another one is a caller bug. */
export function checkDatabase(catalog: Catalog, database: string | null): void {
  if (database !== null && database !== catalog.database)
    throw suiteError(
      'INVALID_INPUT',
      `This session is connected to database "${catalog.database}", not "${database}".`,
    );
}

export const notFound = (ref: Pick<ObjectRef, 'schema' | 'name'>, what: string = 'object') =>
  suiteError('NOT_FOUND', `The ${what} ${qualifiedName(ref.schema, ref.name)} does not exist.`);

/** pg_class.relkind → the explorer's object kind. */
export function relationKind(relkind: string, isPartition: boolean): ObjectKind | null {
  if (isPartition && (relkind === 'r' || relkind === 'p' || relkind === 'f')) return 'partition';
  switch (relkind) {
    case 'r':
    case 'p':
      return 'table';
    case 'v':
      return 'view';
    case 'm':
      return 'materializedView';
    case 'f':
      return 'foreignTable';
    case 'S':
      return 'sequence';
    case 'i':
    case 'I':
      return 'index';
    default:
      return null;
  }
}

export const ref = (
  database: string,
  schema: string,
  name: string,
  kind: ObjectKind,
  signature?: string,
): ObjectRef =>
  signature === undefined
    ? { connectionId: '', database, schema, name, kind }
    : { connectionId: '', database, schema, name, kind, signature };
