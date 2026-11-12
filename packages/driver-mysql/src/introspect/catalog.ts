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

/** The session, reporting each query to `opts.onStatement` when there is one. */
export const reporting = (session: MysqlSession, opts?: IntrospectOptions): CatalogSession =>
  opts?.onStatement
    ? {
        server: session.server,
        connection: session.connection,
        currentDatabase: () => session.currentDatabase(),
        introspect: opts,
      }
    : session;

export function queryText(session: CatalogSession, sql: string): Promise<TextRow[]> {
  return reportStatement(
    session.introspect,
    sql,
    () => rawQuery(session, sql),
    (rows) => rows.length,
  );
}

function rawQuery(session: CatalogSession, sql: string): Promise<TextRow[]> {
  return new Promise((resolve, reject) => {
    session.connection.query({ sql, rowsAsArray: true }, (error, rows) => {
      if (error) return reject(mapQueryError(error, sql));
      if (!Array.isArray(rows)) return resolve([]);
      resolve(
        (rows as unknown as (Buffer | null)[][]).map((row) =>
          row.map((cell) => (cell === null ? null : cell.toString('utf8'))),
        ),
      );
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
