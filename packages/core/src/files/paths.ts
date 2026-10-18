import { realpath } from 'node:fs/promises';
import path from 'node:path';

import type { CorePaths } from '../services';
import { errnoCode, fileError, invalidFile } from './errors';

// Database 1.x §6.4: SQL files never lead into {brand}'s own data, temp or logs folder, also through a symlink.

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
 * The input as an absolute path (path.resolve: a symlink's own path, not its target) and its real path, for the
 * checks and the write. INVALID_INPUT `appData` when the real path is inside the data, temp or logs folder.
 */
export async function resolveSqlFile(
  input: string,
  paths: CorePaths,
): Promise<{ path: string; real: string }> {
  const resolved = path.resolve(input);
  const real = await realPathOf(resolved);
  const folders = await Promise.all(
    [paths.dataDir, paths.tempDir, paths.logsDir].map((folder) => realPathOf(path.resolve(folder))),
  );
  if (folders.some((folder) => within(folder, real)))
    throw invalidFile('appData', `${path.basename(resolved)} is in a folder the app keeps its own data in`);
  return { path: resolved, real };
}
