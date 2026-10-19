import type { BigIntStats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { CorePaths } from '../services';
import { changedFile, errnoCode, fileError, invalidFile } from './errors';
import { chainOf, identityFrom, identityOf, type Link } from './identity';

// Database 1.x §6.4: SQL files, and the paths the transfer and import/export methods take (ROB-99), never lead into
// {brand}'s own data, temp, logs or install folders, also through a symlink or another path to the same folder
// (identity.ts).

/** macOS and Windows file systems ignore case by default, so the folder check does too. */
const fold = (value: string): string =>
  process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;

const within = (folder: string, candidate: string): boolean => {
  const [root, target] = [fold(folder), fold(candidate)];
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
};

/**
 * The real path of an absolute path; for one that doesn't exist (yet), its nearest existing folder's plus the rest.
 * Fails closed: a path that can't be resolved (a link loop, a folder it can't search) is IO_ERROR, never checked
 * unresolved.
 */
export async function realPathOf(target: string): Promise<string> {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      const parent = path.dirname(current);
      if ((errnoCode(error) !== 'ENOENT' && errnoCode(error) !== 'ENOTDIR') || parent === current)
        throw fileError(error, target, 'opened');
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** A folder by its real path and its identity. */
async function folderOf(folder: string): Promise<Link> {
  const real = await realPathOf(path.resolve(folder));
  return { path: real, id: await identityOf(real) };
}

/** Whether the path `chain` leads to is `folder` or inside it, by real path or by the identity of any folder on it. */
const inside = (folder: Link, chain: readonly Link[]): boolean =>
  within(folder.path, chain[0]!.path) || (folder.id !== null && chain.some((link) => link.id === folder.id));

/**
 * Folders that hold earlier cores' temp folders: the core's temp folder is <tmp>/suite-<pid>, so its parent, and on
 * POSIX also /tmp and /var/tmp, where a core run with another TMPDIR left its own.
 */
const TEMP_PARENTS = process.platform === 'win32' ? [] : ['/tmp', '/var/tmp'];

/**
 * Whether the path is in a folder named like the temp folder up to its process id, in one of the temp parents: this
 * covers every earlier core's (a crashed one leaves its folder, and a tool's option file there can hold a password)
 * and the importers' suite-* folders. False when the temp folder's name ends in no number.
 */
async function inTempSibling(chain: readonly Link[], tempDir: string): Promise<boolean> {
  const prefix = /^(.+-)\d+$/.exec(path.basename(tempDir))?.[1];
  if (prefix === undefined) return false;
  const parents = await Promise.all(
    [path.dirname(path.resolve(tempDir)), ...TEMP_PARENTS].map((folder) => folderOf(folder)),
  );
  return chain.slice(0, -1).some((link, index) => {
    if (!fold(path.basename(link.path)).startsWith(fold(prefix))) return false;
    const parent = chain[index + 1]!;
    return parents.some(
      (temp) => fold(temp.path) === fold(parent.path) || (temp.id !== null && temp.id === parent.id),
    );
  });
}

/** INVALID_INPUT unless absolute: the core has no working folder a relative path could mean (as results.saveCell). */
export function requireAbsolute(input: string): void {
  if (!path.isAbsolute(input)) throw suiteError('INVALID_INPUT', 'The file path must be absolute');
}

/**
 * The identity of the file at `real` itself (lstat), never of what a link there leads to; null when nothing is there.
 * realpath resolved every link, so a link there now was swapped in since: IO_ERROR EAGAIN (re-check of #78).
 */
async function ownIdentityOf(real: string, name: string): Promise<string | null> {
  let info: BigIntStats;
  try {
    info = await lstat(real, { bigint: true });
  } catch {
    return null;
  }
  if (info.isSymbolicLink()) throw changedFile(name);
  return identityFrom(info);
}

/**
 * The input as an absolute path (path.resolve: a symlink's own path, not its target) and its real path, for the
 * checks and the write, and the file's own identity now (null: nothing there), so a read can tell the file it opens is
 * the one checked. INVALID_INPUT `appData` when the real path is inside the data, temp, logs, install or resources
 * folder, or an earlier core's temp folder, by path or by folder identity.
 */
export async function resolveFile(
  input: string,
  paths: CorePaths,
): Promise<{ path: string; real: string; id: string | null }> {
  requireAbsolute(input);
  const resolved = path.resolve(input);
  const name = path.basename(resolved);
  const real = await realPathOf(resolved);
  const [id, above, folders] = await Promise.all([
    ownIdentityOf(real, name),
    chainOf(path.dirname(real)),
    Promise.all(
      [paths.dataDir, paths.tempDir, paths.logsDir, ...(paths.appDirs ?? [])].map((folder) =>
        folderOf(folder),
      ),
    ),
  ]);
  const chain = [{ path: real, id }, ...above];
  if (folders.some((folder) => inside(folder, chain)) || (await inTempSibling(chain, paths.tempDir)))
    throw invalidFile('appData', `${name} is in one of the app's own folders`);
  return { path: resolved, real, id };
}
