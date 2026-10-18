import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { open } from 'node:fs/promises';

// Database 1.x §6.3: SHA-256 of a file's bytes, cached by (path, size, mtime, inode), so sqlFiles.stat costs one
// stat per file unless the file changed.

export interface HashCache {
  /** The cached hash when size, mtime and inode match `info`, else the file is read and hashed. */
  hash(file: string, info: Stats): Promise<string>;
  /** Records a hash already known (the bytes just read or written). */
  remember(file: string, info: Stats, hash: string): void;
  forget(file: string): void;
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Streams the file through SHA-256; opened without blocking, so a file swapped for a FIFO can't hang the core. */
async function hashFile(file: string): Promise<string> {
  const digest = createHash('sha256');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  // The stream closes the handle when it ends or fails.
  for await (const chunk of handle.createReadStream()) digest.update(chunk as Buffer);
  return digest.digest('hex');
}

export function createHashCache(): HashCache {
  const entries = new Map<string, { size: number; mtimeMs: number; ino: number; hash: string }>();
  const remember = (file: string, info: Stats, hash: string) =>
    entries.set(file, { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino, hash });
  return {
    async hash(file, info) {
      const entry = entries.get(file);
      if (entry?.size === info.size && entry.mtimeMs === info.mtimeMs && entry.ino === info.ino)
        return entry.hash;
      const hash = await hashFile(file);
      remember(file, info, hash);
      return hash;
    },
    remember,
    forget: (file) => entries.delete(file),
  };
}
