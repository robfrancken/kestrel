import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { migrate } from './migrate';

// The app database file (spec 01 §4.6): WAL, foreign keys on, and mode 0600 on POSIX because it holds ciphertext and
// SQL history (WP 1.7 item 1).

const PRIVATE = 0o600;

function makePrivate(file: string): void {
  if (process.platform === 'win32') return;
  if (existsSync(file)) chmodSync(file, PRIVATE);
}

/** Opens (creating if needed) and migrates the database at `file`. */
export function openDatabase(file: string): Database.Database {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Create the file with the right mode before SQLite does, and tighten one that already exists.
  closeSync(openSync(file, 'a', PRIVATE));
  makePrivate(file);
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = NORMAL');
    db.pragma('busy_timeout = 2000');
    migrate(db);
    // SQLite creates the -wal and -shm files with the main file's mode minus the umask; make sure of them too.
    makePrivate(`${file}-wal`);
    makePrivate(`${file}-shm`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
