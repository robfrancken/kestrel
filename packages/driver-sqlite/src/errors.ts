import { suiteError, type SuiteErrorException } from '@suite/contracts';

import type { WorkerError } from './worker/protocol';

// SQLite errors → SuiteError (spec 02 §3, WP 1.3 item 6). SQLite has no secrets; messages may name the file.

/** better-sqlite3 reports extended codes (SQLITE_BUSY_SNAPSHOT); the primary code is the part before the second _. */
const primary = (code: string | null): string | null => code?.split('_').slice(0, 2).join('_') ?? null;

/** Maps an error from opening the database. */
export function openError(error: WorkerError, file: string): SuiteErrorException {
  const extras = error.sqliteCode ? { engineCode: error.sqliteCode } : {};
  if (error.missing) return suiteError('NOT_FOUND', `The database file ${file} does not exist`, extras);
  if (primary(error.sqliteCode) === 'SQLITE_NOTADB')
    return suiteError('IO_ERROR', `${file} is not a SQLite database`, extras);
  return suiteError('IO_ERROR', `Could not open ${file}: ${error.message}`, extras);
}

/** The lock is as often the app's own open transaction, in a query tab, as another program's (hunt 8 F10). */
export const LOCKED_HINT =
  'Another connection to the database holds a lock: a query tab with an open transaction, or another program. ' +
  'Commit or roll back that transaction, then try again.';

/** A libSQL file opened as SQLite (WP 5.7 plan §2.2): its vector index and vector functions don't exist here. */
const LIBSQL_ONLY = /^(?:unknown function: libsql_vector_idx\(\)|no such function: vector)/;
const LIBSQL_HINT =
  'This file uses libSQL vector indexes or functions, which SQLite doesn’t have. To change these tables, open the ' +
  'file through a libSQL server (turso dev --db-file <file>) with a libSQL connection.';

type Position = { offset: number; line: number; column: number };

/** A 0-based offset into `sql` as an editor position: 1-based line and column. */
function at(sql: string, offset: number): Position {
  const before = sql.slice(0, offset);
  const lineStart = before.lastIndexOf('\n') + 1;
  return { offset, line: before.split('\n').length, column: offset - lineStart + 1 };
}

/**
 * Where a syntax error is, from the snippet SQLite quotes (`near "x": syntax error`, `unrecognized token: "x"`),
 * looked up in the statement; `incomplete input` points at its end. Undefined when the message names no place.
 */
export function positionOf(message: string, sql: string): Position | undefined {
  if (/^incomplete input/.test(message)) return at(sql, sql.trimEnd().length);
  const snippet = /^(?:near|unrecognized token:) "(.*)"(?::|$)/s.exec(message)?.[1];
  if (!snippet) return undefined;
  let offset = sql.indexOf(snippet);
  if (offset === -1) offset = sql.toLowerCase().indexOf(snippet.toLowerCase());
  return offset === -1 ? undefined : at(sql, offset);
}

/** Maps an error from running `sql`. */
export function queryError(error: WorkerError, sql: string): SuiteErrorException {
  const extras = error.sqliteCode ? { engineCode: error.sqliteCode } : {};
  switch (primary(error.sqliteCode)) {
    case 'SQLITE_READONLY':
      return suiteError('READ_ONLY_VIOLATION', error.message, extras);
    case 'SQLITE_BUSY':
    case 'SQLITE_LOCKED':
      return suiteError('QUERY_ERROR', error.message, { ...extras, hint: LOCKED_HINT, retryable: true });
    default: {
      const position = positionOf(error.message, sql);
      return suiteError('QUERY_ERROR', error.message, {
        ...extras,
        ...(LIBSQL_ONLY.test(error.message) ? { hint: LIBSQL_HINT } : {}),
        ...(position ? { position } : {}),
      });
    }
  }
}
