import { randomBytes } from 'node:crypto';
import { copyFile, rename } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import Database from 'better-sqlite3';

import { ioError, removeQuietly } from '../io';

// SQLite restore (WP 2.5 item 5): replaces the connection's file with the backup when no session is using it. The
// backup is copied next to the target and checked first, so a bad file never replaces a good one. (Opening the backup
// as a new connection is the other choice; the UI does that with connections.save.)

export async function restoreSqlite(backup: string, target: string, signal: AbortSignal): Promise<void> {
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(6).toString('hex')}.part`,
  );
  try {
    await copyFile(backup, temp).catch((error: unknown) => {
      throw ioError(error, `Copying ${backup}`);
    });
    if (signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
    let check: unknown;
    try {
      const db = new Database(temp, { readonly: true, fileMustExist: true });
      try {
        check = db.pragma('quick_check', { simple: true });
      } finally {
        db.close();
      }
    } catch {
      check = null;
    }
    if (check !== 'ok')
      throw suiteError('INVALID_INPUT', `${path.basename(backup)} is not a valid SQLite database`);
    if (signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
    // A stale write-ahead log of the old file must not be replayed over the restored one.
    await removeQuietly(`${target}-wal`);
    await removeQuietly(`${target}-shm`);
    await rename(temp, target).catch((error: unknown) => {
      throw ioError(error, `Replacing ${target}`);
    });
  } finally {
    await removeQuietly(temp);
  }
}
