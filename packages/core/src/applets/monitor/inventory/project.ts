import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

import { resolveInside } from '#core/util/inside-root';
import { lockfileOf, unreadLockfile } from './parse';
import {
  INVENTORY_FILE_MAX_BYTES,
  LOCKFILES,
  lockfilesIn,
  type InventoryFile,
  type LockfileFormat,
} from './types';

// Monitor applet design §4.6 step 1, "Project" (WP 16.10): the same lockfiles as a live release's, from the top of the
// local Project folder. A file is read only where it resolves inside the folder (a link could lead anywhere), at most
// 16 MiB of it; `.env`, `.npmrc` and `auth.json` are never read.

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/** The file's text, or why it wasn't read: over the cap, or not a regular file the user can read. */
async function readCapped(real: string): Promise<{ text: string } | { state: 'tooLarge' | 'unreadable' }> {
  const unreadable = { state: 'unreadable' } as const;
  let handle;
  try {
    handle = await open(real, 'r');
  } catch {
    return unreadable;
  }
  try {
    if (!(await handle.stat()).isFile()) return unreadable;
    // One byte past the cap tells a file that grew since apart from one that fits.
    const buffer = Buffer.alloc(INVENTORY_FILE_MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > INVENTORY_FILE_MAX_BYTES) return { state: 'tooLarge' };
    }
    return { text: buffer.subarray(0, length).toString('utf8') };
  } catch {
    return unreadable;
  } finally {
    await handle.close();
  }
}

async function readOne(
  rootPath: string,
  file: string,
  format: LockfileFormat,
): Promise<InventoryFile | null> {
  const where = await resolveInside(rootPath, path.join(rootPath, ...file.split('/'))).catch(() => null);
  if (where === null || where.state === 'outside') return unreadLockfile(format, file, 'unreadable');
  if (where.state === 'missing') return null;
  const read = await readCapped(where.real);
  return 'text' in read ? lockfileOf(format, file, read.text) : unreadLockfile(format, file, read.state);
}

/** The Project folder's lockfiles, in MON-21's order; none when the folder can't be read. */
export async function readProjectInventory(rootPath: string): Promise<InventoryFile[]> {
  let names: string[];
  try {
    names = await readdir(rootPath);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return [];
    throw error;
  }
  const present = new Set(names);
  // installed.json is in a folder: it is looked for, and composer.lock read only without it.
  const installed = LOCKFILES[0]!;
  const found = await readOne(rootPath, installed.file, installed.format);
  if (found !== null) present.add(installed.file);
  const files: InventoryFile[] = [];
  for (const { file, format } of lockfilesIn(present)) {
    const read = file === installed.file ? found : await readOne(rootPath, file, format);
    if (read !== null) files.push(read);
  }
  return files;
}
