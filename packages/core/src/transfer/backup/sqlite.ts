import { randomBytes } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import Database from 'better-sqlite3';

import { ioError, removeQuietly, requireFolder } from '../io';

// SQLite backup (WP 2.5 item 5, acceptance criterion 6): better-sqlite3's online backup() copies the database page by
// page while it stays open and in use, into a temporary file renamed into place when done.

/** Pages copied per step. */
const PAGES_PER_STEP = 256;

export async function backupSqlite(
  source: string,
  target: string,
  signal: AbortSignal,
  onProgress: (donePages: number, totalPages: number, pageSize: number) => void,
): Promise<{ pages: number; pageSize: number }> {
  await requireFolder(path.dirname(target));
  const temp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(6).toString('hex')}.part`,
  );
  let db: Database.Database;
  try {
    db = new Database(source, { readonly: true, fileMustExist: true });
  } catch (error) {
    throw ioError(error, `Opening ${source}`);
  }
  try {
    const pageSize = Number(db.pragma('page_size', { simple: true }));
    const result = await db.backup(temp, {
      progress({ totalPages, remainingPages }) {
        onProgress(totalPages - remainingPages, totalPages, pageSize);
        // Throwing from the callback aborts the backup.
        if (signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
        return PAGES_PER_STEP;
      },
    });
    if (signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
    // backup() reports before each step only; the last step's completion is reported here.
    onProgress(result.totalPages, result.totalPages, pageSize);
    await rename(temp, target).catch((error: unknown) => {
      throw ioError(error, `Saving ${target}`);
    });
    return { pages: result.totalPages, pageSize };
  } catch (error) {
    await removeQuietly(temp);
    throw error;
  } finally {
    db.close();
  }
}
