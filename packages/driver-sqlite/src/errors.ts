import { ftError, type FtErrorException } from '@suite/contracts';

import type { WorkerError } from './worker/protocol';

// SQLite errors → FtError (spec 02 §3, WP 1.3 item 6). SQLite has no secrets; messages may name the file.

/** better-sqlite3 reports extended codes (SQLITE_BUSY_SNAPSHOT); the primary code is the part before the second _. */
const primary = (code: string | null): string | null => code?.split('_').slice(0, 2).join('_') ?? null;

/** Maps an error from opening the database. */
export function openError(error: WorkerError, file: string): FtErrorException {
  const extras = error.sqliteCode ? { engineCode: error.sqliteCode } : {};
  if (error.missing) return ftError('NOT_FOUND', `The database file ${file} does not exist`, extras);
  if (primary(error.sqliteCode) === 'SQLITE_NOTADB')
    return ftError('IO_ERROR', `${file} is not a SQLite database`, extras);
  return ftError('IO_ERROR', `Could not open ${file}: ${error.message}`, extras);
}

/** Maps an error from running a statement. */
export function queryError(error: WorkerError): FtErrorException {
  const extras = error.sqliteCode ? { engineCode: error.sqliteCode } : {};
  switch (primary(error.sqliteCode)) {
    case 'SQLITE_READONLY':
      return ftError('READ_ONLY_VIOLATION', error.message, extras);
    default:
      return ftError('QUERY_ERROR', error.message, extras);
  }
}
