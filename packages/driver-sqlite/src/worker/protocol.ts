import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ExecuteResult } from '@suite/driver-api';

// The messages between a SqliteSession (main thread) and its worker thread (WP 1.3 item 2). Types only: the worker
// runs this file's importers directly under Node, so nothing here may need compiling.

/** How the worker opens its database; passed as `workerData`. */
export interface OpenOptions {
  /** A path (with `~` already expanded) or `:memory:`. */
  file: string;
  /** Open the file read-only and set `PRAGMA query_only = ON`. */
  readOnly: boolean;
  /** Create the file when it does not exist. Ignored for read-only sessions. */
  create: boolean;
  foreignKeys: boolean;
  busyTimeoutMs: number;
}

/** A SQLite error as it crosses the thread boundary; the main thread maps it to a SuiteError. */
export interface WorkerError {
  /** better-sqlite3's `SqliteError.code`, e.g. 'SQLITE_BUSY'; null for errors that are not SQLite's. */
  sqliteCode: string | null;
  message: string;
  /** Set when opening failed: whether the file (or, for a new file, its folder) exists. */
  missing?: boolean;
}

/** Parameters for catalog queries. */
export type QueryParam = string | number | null;

/** A value bound to one `?` of an executed statement (WP 5.13): NULL, INTEGER (bigint), REAL, TEXT or BLOB. */
export type SqliteBindValue = null | number | bigint | string | Uint8Array;

/** A catalog query's row, as better-sqlite3 returns it (safe integers off). */
export type QueryRow = Record<string, unknown>;

export type ToWorker =
  | { type: 'query'; id: number; sql: string; params: QueryParam[] }
  /** Runs one statement with `params` bound to its `?`. `command` is its first keyword(s), worked out on the main thread. */
  | {
      type: 'execute';
      id: number;
      sql: string;
      params: SqliteBindValue[];
      batchSize: number;
      command: string | null;
    }
  /** The main thread consumed the last `rows` batch; `stop` ends the stream early. */
  | { type: 'ack'; id: number; stop: boolean }
  | { type: 'close'; id: number };

export type FromWorker =
  | { type: 'opened'; version: string }
  | { type: 'openFailed'; error: WorkerError }
  | { type: 'queried'; id: number; rows: QueryRow[] }
  | { type: 'columns'; id: number; columns: ColumnMeta[] }
  /** A batch of rows; the worker sends the next one only after the main thread's `ack`. */
  | { type: 'rows'; id: number; rows: CellValue[][] }
  | { type: 'executed'; id: number; result: ExecuteResult; inTransaction: boolean }
  | { type: 'closed'; id: number }
  | { type: 'failed'; id: number; error: WorkerError; inTransaction: boolean };
