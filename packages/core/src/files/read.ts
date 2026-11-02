import { constants, type Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { SQL_FILE_MAX_BYTES, SuiteErrorException, type SqlFileRead } from '@suite/contracts';

import type { CorePaths } from '../services';
import { decode } from './encoding';
import { changedFile, errnoCode, fileError, invalidFile, MAX_MB } from './errors';
import { sha256, type HashCache } from './hash-cache';
import { identityFrom } from './identity';
import { resolveChosenFile, type SqlFileGrants } from './grants';

// Database 1.x §6.3: reading a SQL file.

/** Opens a file to read without blocking (a FIFO would wait for a writer) and, on POSIX, without following a link. */
export function openNoFollow(file: string): Promise<FileHandle> {
  return open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
}

/**
 * A regular file's text through openNoFollow: null when it is missing, a link (POSIX), not a regular file, bigger than
 * `maxBytes` or unreadable. For files of a folder whose contents someone else wrote (a site's project, local sites
 * design §3.1), so a link there can't make the core read a file outside it. At most `maxBytes + 1` bytes are read (one past
 * the size checked), so a file that grows after its size was checked is refused, never read past the cap (review of
 * #495).
 */
export async function readTextNoFollow(file: string, maxBytes: number): Promise<string | null> {
  let handle: FileHandle;
  try {
    handle = await openNoFollow(file);
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return null;
    // One byte past the size checked: if it arrives, the file grew since (or past the cap), and is refused.
    const expected = Math.min(info.size, maxBytes);
    const buffer = Buffer.alloc(expected + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    return total > expected ? null : buffer.toString('utf8', 0, total);
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Reads a regular file of at most SQL_FILE_MAX_BYTES. Opened without blocking (a FIFO would wait for a writer) and
 * checked on the open handle, so a folder, device or FIFO is refused unread and a file that grows is cut off. The
 * handle must be the file the checks saw (`checked`, its own identity then): one swapped for a link since is refused
 * unread (review of #78, L2). On POSIX the open doesn't follow a link at all (O_NOFOLLOW: ELOOP); Windows has no
 * such flag, and there the handle has the target's identity, never the link's own the checks took.
 */
async function readBytes(
  real: string,
  name: string,
  checked: string | null,
): Promise<{ bytes: Uint8Array; info: Stats }> {
  const handle = await openNoFollow(real).catch((error: unknown) => {
    throw errnoCode(error) === 'ELOOP' ? changedFile(name) : error;
  });
  try {
    if (identityFrom(await handle.stat({ bigint: true })) !== checked) throw changedFile(name);
    const info = await handle.stat();
    if (!info.isFile()) throw invalidFile('notAFile', `${name} is not a file`);
    const tooLarge = () =>
      invalidFile(
        'tooLarge',
        `${name} is over ${MAX_MB} MB`,
        'Use File → Run SQL file… for files this large',
      );
    if (info.size > SQL_FILE_MAX_BYTES) throw tooLarge();
    const buffer = Buffer.alloc(Math.min(info.size, SQL_FILE_MAX_BYTES) + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > SQL_FILE_MAX_BYTES) throw tooLarge();
      if (total === buffer.length) break;
    }
    return { bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, total), info };
  } finally {
    await handle.close();
  }
}

export async function readSqlFile(
  input: string,
  deps: { paths: CorePaths; hashes: HashCache; grants: SqlFileGrants },
): Promise<SqlFileRead> {
  const { path: file, real, id } = await resolveChosenFile(input, deps);
  const name = path.basename(file);
  let read: { bytes: Uint8Array; info: Stats };
  try {
    read = await readBytes(real, name, id);
  } catch (error) {
    throw error instanceof SuiteErrorException ? error : fileError(error, file, 'read');
  }
  const decoded = decode(read.bytes);
  if ('reason' in decoded)
    throw decoded.reason === 'binary'
      ? invalidFile('binary', `${name} is not a text file`)
      : invalidFile('encoding', `${name} is not UTF-8 or UTF-16 text`);
  const hash = sha256(read.bytes);
  deps.hashes.remember(real, read.info, hash);
  return {
    path: file,
    ...decoded,
    hash,
    size: read.bytes.length,
    modifiedAt: read.info.mtime.toISOString(),
  };
}
