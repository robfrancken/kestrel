import { constants } from 'node:fs';
import { copyFile, cp, lstat, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { ensureFolderInside } from '#core/util/inside-root';

// Local sites design §9.1: the files the core writes in a branch's worktree (its .env, its SQLite file, its cloned
// vendor/ and node_modules/). The branch's own files may be a pull request from a fork, so none of them can steer a
// write: every folder must resolve inside the worktree, and the file itself is replaced without following whatever the
// branch committed there (a link to the user's main .env, say).

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

const outside = (what: string) =>
  suiteError('IO_ERROR', `${what} leads outside the worktree`, { data: { reason: 'folderMissing' } });

/** The folder of `file` (under `worktree`), created and checked to resolve inside it. */
function folderInside(worktree: string, file: string): Promise<string> {
  const relative = path.relative(worktree, path.dirname(file));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw outside(file);
  return ensureFolderInside(worktree, relative === '' ? [] : relative.split(path.sep), {
    create: (code) => suiteError('IO_ERROR', `Creating the folder of ${file} failed (${code})`),
    outside: () => outside(path.dirname(file)),
  });
}

/** Removes `file` itself (a link, never its target); a folder there is refused. */
async function clear(file: string): Promise<void> {
  try {
    if ((await lstat(file)).isDirectory()) throw suiteError('IO_ERROR', `${file} is a folder`);
    await unlink(file);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

/**
 * Throws (IO_ERROR) unless `file` is a regular file, not a link, in a folder that still resolves inside the worktree:
 * what the core may grant once it made it, since the worktree's own processes could swap it since (review of #270).
 */
export async function regularFileInside(worktree: string, file: string): Promise<void> {
  await folderInside(worktree, file);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile()) throw suiteError('IO_ERROR', `${file} is not a regular file`);
}

/** What `file` itself is: its device and inode for a regular file, 'other' for anything else there, null for nothing. */
async function identity(file: string): Promise<string | null> {
  try {
    const info = await lstat(file, { bigint: true });
    return info.isFile() ? `${info.dev}:${info.ino}` : 'other';
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? null : 'other';
  }
}

/**
 * Notes what each of `files` (in the worktree) is now. The check it returns throws (IO_ERROR) unless each is still
 * missing, or still the same regular file in a folder that resolves inside the worktree: what an update's checkout
 * must leave alone (review of #305).
 */
export async function holdFiles(worktree: string, files: readonly string[]): Promise<() => Promise<void>> {
  const held = await Promise.all(files.map(identity));
  return async () => {
    for (const [i, file] of files.entries()) {
      const now = await identity(file);
      if (now !== held[i])
        throw suiteError('IO_ERROR', `The checkout replaced ${file}: remove the branch site`);
      if (now !== null) await regularFileInside(worktree, file);
    }
  };
}

/** Writes `text` to `file` in the worktree, user-only (0600), replacing what was there without following it. */
export async function writeInside(worktree: string, file: string, text: string): Promise<void> {
  await folderInside(worktree, file);
  await clear(file);
  await writeFile(file, text, { flag: 'wx', mode: 0o600 });
}

/** Copies `source` (the main checkout's SQLite file) to `file` in the worktree, as writeInside does. */
export async function copyInside(worktree: string, source: string, file: string): Promise<void> {
  await folderInside(worktree, file);
  await clear(file);
  await copyFile(source, file, constants.COPYFILE_EXCL);
}

/**
 * Clones the folder `source` to `target` (vendor/, node_modules/) copy-on-write, where the filesystem can (APFS, Btrfs,
 * XFS); false, with nothing left behind, where it can't or `target` exists already.
 */
export async function cloneInside(worktree: string, source: string, target: string): Promise<boolean> {
  await folderInside(worktree, target);
  try {
    await lstat(target);
    return false;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  try {
    await cp(source, target, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE_FORCE,
      errorOnExist: true,
      force: false,
      verbatimSymlinks: true,
    });
    return true;
  } catch {
    await rm(target, { recursive: true, force: true });
    return false;
  }
}
