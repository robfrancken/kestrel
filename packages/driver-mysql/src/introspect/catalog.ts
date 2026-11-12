import { suiteError, type ObjectRef } from '@suite/contracts';

import { reportStatement, type IntrospectOptions } from '@suite/driver-api';

import { mapQueryError } from '../errors';
import type { MysqlSession } from '../session';

// Catalog queries for introspection: every cell comes back as utf8 text (information_schema and SHOW output are
// text, and the session's binary-charset mapping would turn them into bytes). Names go into the SQL as
// `_utf8mb4 X'…'` literals, which mean the same with NO_BACKSLASH_ESCAPES on or off and can't break out of quotes.

export type TextRow = (string | null)[];

export const SYSTEM_DATABASES: ReadonlySet<string> = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
]);

/** A string literal for catalog queries, independent of sql_mode. */
export const lit = (value: string): string => `_utf8mb4 X'${Buffer.from(value, 'utf8').toString('hex')}'`;

/** A backtick-quoted identifier. */
export const ident = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

/** What introspection uses of a session. `introspect` holds the call's options: each query is reported (SQL-12). */
export type CatalogSession = Pick<MysqlSession, 'server' | 'connection' | 'currentDatabase'> & {
  readonly introspect?: IntrospectOptions;
};

export function queryText(session: CatalogSession, sql: string): Promise<TextRow[]> {
  return reportStatement(
    session.introspect,
    sql,
    async () => (await rawQuery(session, sql)).rows,
    (rows) => rows.length,
  );
}

/** Rows by column name, for statements whose columns differ by version (SHOW REPLICA STATUS). */
export function queryRecords(session: CatalogSession, sql: string): Promise<Record<string, string | null>[]> {
  return reportStatement(
    session.introspect,
    sql,
    async () => {
      const { rows, names } = await rawQuery(session, sql);
      return rows.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i] ?? null])));
    },
    (rows) => rows.length,
  );
}

/** The session, reporting each query to `opts.onStatement` when there is one. */
export function reportingSession(session: CatalogSession, opts?: IntrospectOptions): CatalogSession {
  return opts?.onStatement
    ? {
        server: session.server,
        connection: session.connection,
        currentDatabase: () => session.currentDatabase(),
        introspect: opts,
      }
    : session;
}

function rawQuery(session: CatalogSession, sql: string): Promise<{ rows: TextRow[]; names: string[] }> {
  return new Promise((resolve, reject) => {
    session.connection.query({ sql, rowsAsArray: true }, (error, rows, fields) => {
      if (error) return reject(mapQueryError(error, sql, false, session.server.flavor));
      if (!Array.isArray(rows)) return resolve({ rows: [], names: [] });
      resolve({
        rows: (rows as unknown as (Buffer | null)[][]).map((row) =>
          row.map((cell) => (cell === null ? null : cell.toString('utf8'))),
        ),
        names: Array.isArray(fields) ? fields.map((field) => field.name) : [],
      });
    });
  });
}

export const str = (value: string | null | undefined): string => value ?? '';
export const num = (value: string | null | undefined): number | null =>
  value === null || value === undefined || value === '' ? null : Number(value);

/** The database a ref points into: its own, else the session's current one. */
export async function databaseOf(session: CatalogSession, database: string | null): Promise<string> {
  const name =
    database ??
    (await reportStatement(
      session.introspect,
      'SELECT DATABASE()',
      () => session.currentDatabase(),
      () => 1,
    ));
  if (name === null) throw suiteError('INVALID_INPUT', 'No database is selected.');
  return name;
}

/** `ref.database` as an ObjectRef's database field needs it, and the database to query. */
export const refIn = (database: string, name: string, kind: ObjectRef['kind']): ObjectRef => ({
  connectionId: '',
  database,
  schema: null,
  name,
  kind,
});

/** A referenced database name as the contracts' `schema` fields carry it: null when it's the same database. */
export const otherDatabase = (database: string, referenced: string | null): string | null =>
  referenced === null || referenced === database ? null : referenced;
