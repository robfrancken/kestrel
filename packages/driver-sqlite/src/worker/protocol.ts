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

/** A SQLite error as it crosses the thread boundary; the main thread maps it to an FtError. */
export interface WorkerError {
  /** better-sqlite3's `SqliteError.code`, e.g. 'SQLITE_BUSY'; null for errors that are not SQLite's. */
  sqliteCode: string | null;
  message: string;
  /** Set when opening failed: whether the file (or, for a new file, its folder) exists. */
  missing?: boolean;
}

/** Parameters for catalog queries. */
export type QueryParam = string | number | null;

/** A catalog query's row, as better-sqlite3 returns it (safe integers off). */
export type QueryRow = Record<string, unknown>;

export type ToWorker =
  { type: 'query'; id: number; sql: string; params: QueryParam[] } | { type: 'close'; id: number };

export type FromWorker =
  | { type: 'opened'; version: string }
  | { type: 'openFailed'; error: WorkerError }
  | { type: 'queried'; id: number; rows: QueryRow[] }
  | { type: 'closed'; id: number }
  | { type: 'failed'; id: number; error: WorkerError; inTransaction: boolean };
