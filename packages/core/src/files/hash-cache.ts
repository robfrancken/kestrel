import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES } from '@suite/contracts';

import { invalidFile } from './errors';

// Database 1.x §6.3: SHA-256 of a file's bytes, cached by (path, size, mtime, inode), so sqlFiles.stat costs one
// stat per file unless the file changed.

/** A hash, and the file information it belongs to (the open handle's, when the file was read for it). */
export interface Hashed {
  hash: string;
  info: Stats;
}

export interface HashCache {
  /** The cached hash when size, mtime and inode match `info`, else the file is read and hashed. */
  hash(file: string, info: Stats): Promise<Hashed>;
  /** Records a hash already known (the bytes just read or written). */
  remember(file: string, info: Stats, hash: string): void;
  forget(file: string): void;
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * A file over SQL_FILE_MAX_BYTES isn't read: no tab can hold it, so it only has to differ from every hash a tab
 * holds. Its "hash" is one of its size, mtime and inode: stable while the file is, and never a content hash.
 */
const oversized = (info: Stats): string =>
  sha256(Buffer.from(`oversized:${info.size}:${info.mtimeMs}:${info.ino}`));

/**
 * Streams the file through SHA-256. Opened without blocking, so a file swapped for a FIFO can't hang the core, and
 * checked on the open handle: the hash and the information returned are the same file's, and at most its size then
 * is read.
 */
async function hashFile(file: string): Promise<Hashed> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let streaming = false;
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw invalidFile('notAFile', `${path.basename(file)} is not a file`);
    if (info.size > SQL_FILE_MAX_BYTES) return { hash: oversized(info), info };
    if (info.size === 0) return { hash: sha256(new Uint8Array()), info };
    const digest = createHash('sha256');
    // The stream closes the handle when it ends or fails.
    streaming = true;
    for await (const chunk of handle.createReadStream({ start: 0, end: info.size - 1 }))
      digest.update(chunk as Buffer);
    return { hash: digest.digest('hex'), info };
  } finally {
    if (!streaming) await handle.close();
  }
}

export function createHashCache(): HashCache {
  const entries = new Map<string, { size: number; mtimeMs: number; ino: number; hash: string }>();
  const remember = (file: string, info: Stats, hash: string) =>
    entries.set(file, { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino, hash });
  return {
    async hash(file, info) {
      if (info.size > SQL_FILE_MAX_BYTES) return { hash: oversized(info), info };
      const entry = entries.get(file);
      if (entry?.size === info.size && entry.mtimeMs === info.mtimeMs && entry.ino === info.ino)
        return { hash: entry.hash, info };
      const hashed = await hashFile(file);
      if (hashed.info.size <= SQL_FILE_MAX_BYTES) remember(file, hashed.info, hashed.hash);
      return hashed;
    },
    remember,
    forget: (file) => entries.delete(file),
  };
}
