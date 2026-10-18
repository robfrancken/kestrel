import type { SqlFileStat } from '@suite/contracts';

import type { CorePaths } from '../services';
import type { HashCache } from './hash-cache';
import { requireAbsolute, resolveSqlFile } from './paths';
import { currentVersion } from './version';

// Database 1.x §6.3: the change check on tab activation and window focus. A path the core refuses, something other
// than a regular file, and a file that can't be read are all "not there" to the tab (its "no longer on disk" banner).
// A relative path is the caller's mistake: it fails the call.

export async function statSqlFiles(
  paths: readonly string[],
  deps: { paths: CorePaths; hashes: HashCache },
): Promise<SqlFileStat[]> {
  for (const input of paths) requireAbsolute(input);
  return Promise.all(
    paths.map(async (input): Promise<SqlFileStat> => {
      try {
        const { real } = await resolveSqlFile(input, deps.paths);
        const version = await currentVersion(real, deps.hashes);
        return version === null ? { path: input, exists: false } : { path: input, exists: true, ...version };
      } catch {
        return { path: input, exists: false };
      }
    }),
  );
}
