import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { CorePaths } from '../services';
import { errnoCode, fileError, invalidFile } from './errors';

// Database 1.x §6.4: SQL files never lead into {brand}'s own data, temp, logs or install folders, also through a
// symlink.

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
async function realPathOf(target: string): Promise<string> {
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

/**
 * Whether `real` is in a sibling of the temp folder named like it up to its process id: the core's temp folder is
 * <tmp>/suite-<pid>, so this covers every earlier core's (a crashed one leaves its folder, and a tool's option file
 * there can hold a password) and the importers' suite-* folders. False when the temp folder's name ends in no number.
 */
async function inTempSibling(real: string, tempDir: string): Promise<boolean> {
  const prefix = /^(.+-)\d+$/.exec(path.basename(tempDir))?.[1];
  if (prefix === undefined) return false;
  const parent = await realPathOf(path.dirname(path.resolve(tempDir)));
  if (!within(parent, real) || fold(real) === fold(parent)) return false;
  const [first = ''] = real.slice(parent.length).split(path.sep).filter(Boolean);
  return fold(first).startsWith(fold(prefix));
}

/** INVALID_INPUT unless absolute: the core has no working folder a relative path could mean (as results.saveCell). */
export function requireAbsolute(input: string): void {
  if (!path.isAbsolute(input)) throw suiteError('INVALID_INPUT', 'The file path must be absolute');
}

/**
 * The input as an absolute path (path.resolve: a symlink's own path, not its target) and its real path, for the
 * checks and the write. INVALID_INPUT `appData` when the real path is inside the data, temp, logs, install or resources
 * folder, or an earlier core's temp folder.
 */
export async function resolveSqlFile(
  input: string,
  paths: CorePaths,
): Promise<{ path: string; real: string }> {
  requireAbsolute(input);
  const resolved = path.resolve(input);
  const real = await realPathOf(resolved);
  const folders = await Promise.all(
    [paths.dataDir, paths.tempDir, paths.logsDir, ...(paths.appDirs ?? [])].map((folder) =>
      realPathOf(path.resolve(folder)),
    ),
  );
  if (folders.some((folder) => within(folder, real)) || (await inTempSibling(real, paths.tempDir)))
    throw invalidFile('appData', `${path.basename(resolved)} is in one of the app's own folders`);
  return { path: resolved, real };
}
