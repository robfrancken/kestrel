import { mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';

// Folders and files a repository ships (the project file, the shared scratchpads) are used only where they resolve
// inside the Project folder: a link there could lead into another project, or anywhere.

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

const inside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Where `target` (under `rootPath`) really is: inside the Project folder, missing, or somewhere else. */
export type Resolved = { state: 'inside'; real: string } | { state: 'missing' } | { state: 'outside' };

/** Resolves `target` and the Project folder; errors other than a missing path are thrown. */
export async function resolveInside(rootPath: string, target: string): Promise<Resolved> {
  const root = await realpath(rootPath);
  let real: string;
  try {
    real = await realpath(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return { state: 'missing' };
    throw error;
  }
  return inside(root, real) ? { state: 'inside', real } : { state: 'outside' };
}

/**
 * The folder `segments` under `rootPath`, created segment by segment, each checked to resolve inside the Project
 * folder before it is used. Throws `errors.create(errno)` when one can't be created and `errors.outside()` when one
 * leads elsewhere.
 */
export async function ensureFolderInside(
  rootPath: string,
  segments: readonly string[],
  errors: { create(code: string): Error; outside(): Error },
): Promise<string> {
  const root = await realpath(rootPath);
  let current = rootPath;
  for (const segment of segments) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw errors.create(errorCode(error) ?? 'error');
    }
    if (!inside(root, await realpath(current))) throw errors.outside();
  }
  return current;
}

/** A file read inside a folder: its text, or why it wasn't read. */
export type ReadInside = { text: string } | { state: 'tooLarge' | 'unreadable' };

/** At most `maxBytes` of a file: its text, or why it wasn't read (over the cap, or not a regular file it can read). */
async function readCapped(real: string, maxBytes: number): Promise<ReadInside> {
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
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > maxBytes) return { state: 'tooLarge' };
    }
    return { text: buffer.subarray(0, length).toString('utf8') };
  } catch {
    return unreadable;
  } finally {
    await handle.close();
  }
}

/**
 * The file `file` (relative, `/` between its parts) of the folder, read only where it resolves inside it and up to
 * `maxBytes`; null when it isn't there. One that leads elsewhere, or can't be resolved, is unreadable.
 */
export async function readFileInside(
  rootPath: string,
  file: string,
  maxBytes: number,
): Promise<ReadInside | null> {
  const where = await resolveInside(rootPath, path.join(rootPath, ...file.split('/'))).catch(() => null);
  if (where === null || where.state === 'outside') return { state: 'unreadable' };
  if (where.state === 'missing') return null;
  return readCapped(where.real, maxBytes);
}
