import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

import Database from 'better-sqlite3';

import type { FromWorker, OpenOptions, ToWorker, WorkerError } from './protocol';

// The worker thread behind one SqliteSession (WP 1.3 item 2). It owns one better-sqlite3 database and answers the
// messages in protocol.ts one at a time. Node runs this file directly in tests (type stripping), and electron-vite
// builds it as the `sqlite-worker` entry for the app, so it may import only Node built-ins, better-sqlite3, and
// local files by their `.ts` name.

const port = parentPort;
if (!port) throw new Error('The SQLite worker must run in a worker thread');
const options = workerData as OpenOptions;

const post = (message: FromWorker): void => port.postMessage(message);

function errorOf(error: unknown): WorkerError {
  const code = (error as { code?: unknown }).code;
  return {
    sqliteCode: typeof code === 'string' && code.startsWith('SQLITE_') ? code : null,
    message: error instanceof Error ? error.message : String(error),
  };
}

function open(): Database.Database {
  const memory = options.file === ':memory:';
  const readonly = options.readOnly && !memory;
  const db = new Database(options.file, {
    readonly,
    fileMustExist: readonly || !options.create,
  });
  // Never touch journal_mode: the file's owner chose it (WP 1.3 item 2).
  db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs)}`);
  db.pragma(`foreign_keys = ${options.foreignKeys ? 'ON' : 'OFF'}`);
  if (options.readOnly) db.pragma('query_only = ON');
  return db;
}

let db: Database.Database;
try {
  db = open();
} catch (error) {
  const failure = errorOf(error);
  // A folder that does not exist makes better-sqlite3 throw a TypeError before SQLite runs.
  const target = options.create && !options.readOnly ? dirname(options.file) : options.file;
  failure.missing = !existsSync(target);
  post({ type: 'openFailed', error: failure });
  process.exit(0);
}

post({ type: 'opened', version: String(db.prepare('SELECT sqlite_version()').pluck().get()) });

port.on('message', (message: ToWorker) => {
  switch (message.type) {
    case 'query':
      try {
        const stmt = db.prepare(message.sql);
        const rows = stmt.reader ? (stmt.all(...message.params) as Record<string, unknown>[]) : [];
        if (!stmt.reader) stmt.run(...message.params);
        post({ type: 'queried', id: message.id, rows });
      } catch (error) {
        post({ type: 'failed', id: message.id, error: errorOf(error), inTransaction: db.inTransaction });
      }
      return;
    case 'close':
      db.close();
      post({ type: 'closed', id: message.id });
      port.close();
      return;
  }
});
