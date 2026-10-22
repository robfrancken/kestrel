import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

import Database from 'better-sqlite3';

import { columnMetas } from '../columns.ts';
import { mapRow } from '../values.ts';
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

/** Commands whose row count `changes()` reports, and those that also set the last insert rowid. */
const DML = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE']);
const INSERTS = new Set(['INSERT', 'REPLACE']);
/** Statements that manage transactions themselves, or that SQLite won't run (or ignores) inside one. */
const NO_WRAP = new Set([
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'VACUUM',
  'PRAGMA',
  'ATTACH',
  'DETACH',
]);

const acks = new Map<number, (stop: boolean) => void>();
const nextAck = (id: number): Promise<boolean> => new Promise((resolve) => acks.set(id, resolve));

const scalar = (sql: string): unknown => db.prepare(sql).pluck().get();

/**
 * Runs one statement (WP 1.3 item 3). Readers stream in batches, each waiting for the main thread's ack. A write
 * outside a transaction runs inside BEGIN … COMMIT, so a cancel (which ends this thread before COMMIT can run) never
 * leaves a half-reported write committed.
 */
async function execute(message: Extract<ToWorker, { type: 'execute' }>): Promise<void> {
  const { id, command, params } = message;
  const verb = command?.split(' ')[0] ?? '';
  let wrapped = false;
  try {
    const stmt = db.prepare(message.sql);
    stmt.safeIntegers(true);
    const writes = !stmt.readonly;
    wrapped = writes && !db.inTransaction && !NO_WRAP.has(verb);
    if (wrapped) db.exec('BEGIN');
    let rowsAffected: number | null = null;
    let lastInsertId: string | null = null;
    if (stmt.reader) {
      stmt.raw(true);
      const rows = stmt.iterate(...params) as IterableIterator<unknown[]>;
      let next = rows.next();
      const columns = columnMetas(stmt.columns(), next.done ? undefined : next.value);
      const kinds = columns.map((column) => column.kind);
      post({ type: 'columns', id, columns });
      let batch: ReturnType<typeof mapRow>[] = [];
      while (!next.done) {
        batch.push(mapRow(next.value, kinds));
        next = rows.next();
        if (batch.length >= message.batchSize || (next.done && batch.length > 0)) {
          post({ type: 'rows', id, rows: batch });
          batch = [];
          if (await nextAck(id)) {
            rows.return?.();
            break;
          }
        }
      }
      if (writes && DML.has(verb)) {
        rowsAffected = Number(scalar('SELECT changes()'));
        if (INSERTS.has(verb)) lastInsertId = String(scalar('SELECT last_insert_rowid()'));
      }
    } else {
      const info = stmt.run(...params);
      if (DML.has(verb)) {
        rowsAffected = Number(info.changes);
        if (INSERTS.has(verb)) lastInsertId = String(info.lastInsertRowid);
      }
    }
    if (wrapped) db.exec('COMMIT');
    post({
      type: 'executed',
      id,
      result: { returnedRows: stmt.reader, rowsAffected, command, lastInsertId },
      inTransaction: db.inTransaction,
    });
  } catch (error) {
    if (wrapped && db.inTransaction) db.exec('ROLLBACK');
    post({ type: 'failed', id, error: errorOf(error), inTransaction: db.inTransaction });
  }
}

port.on('message', (message: ToWorker) => {
  switch (message.type) {
    case 'execute':
      void execute(message);
      return;
    case 'ack': {
      const resolve = acks.get(message.id);
      acks.delete(message.id);
      resolve?.(message.stop);
      return;
    }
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
