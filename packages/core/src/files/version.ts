import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { SuiteErrorException, type SqlFileVersion } from '@suite/contracts';

import { errnoCode, fileError, invalidFile } from './errors';
import type { HashCache } from './hash-cache';

// Database 1.x §6.3: what is on disk at a SQL file's real path now, for the write's `expect` check and for stat.

export const versionFrom = (info: Stats, hash: string): SqlFileVersion => ({
  hash,
  size: info.size,
  modifiedAt: info.mtime.toISOString(),
});

/**
 * The file's version; null when nothing is there. Something other than a regular file is `notAFile`. A file over
 * SQL_FILE_MAX_BYTES isn't read, and its version matches no tab's (hash-cache.ts).
 */
export async function currentVersion(real: string, hashes: HashCache): Promise<SqlFileVersion | null> {
  let info: Stats;
  try {
    info = await stat(real);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR') {
      hashes.forget(real);
      return null;
    }
    throw fileError(error, real, 'read');
  }
  if (!info.isFile()) throw invalidFile('notAFile', `${path.basename(real)} is not a file`);
  try {
    const hashed = await hashes.hash(real, info);
    return versionFrom(hashed.info, hashed.hash);
  } catch (error) {
    throw error instanceof SuiteErrorException ? error : fileError(error, real, 'read');
  }
}
