import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { sitesError } from '../view';

// Where an instance's sockets go (the #346 review, blocker 1). A Unix socket's path has a limit, 103 bytes on macOS and
// 107 on Linux, and a run folder in a long home or temp folder passes it. Postgres can do without its socket, but MySQL
// and MariaDB can't, so such an instance gets a short run folder, /tmp/suite-<uid>/<hash of its own>, which has to be a
// real folder of this user's at both levels (/tmp is everyone's), made 0700, or nothing starts. Windows has no sockets.

const SOCKET_PATH_MAX: Partial<Record<NodeJS.Platform, number>> = { darwin: 103 };
const SOCKET_PATH_MAX_ELSEWHERE = 107;
/** The longest socket name a kind makes in its run folder: `.s.PGSQL.65535`, `mariadbd.sock`. */
const SOCKET_NAME_MAX = 16;

/** The instance's run folder `run`, or a short one under /tmp where a socket in `run` would pass the OS's limit. */
export function runFolder(run: string, platform: NodeJS.Platform, uid: number): string {
  if (platform === 'win32') return run;
  const max = SOCKET_PATH_MAX[platform] ?? SOCKET_PATH_MAX_ELSEWHERE;
  if (Buffer.byteLength(run) + 1 + SOCKET_NAME_MAX <= max) return run;
  const hash = createHash('sha256').update(run).digest('hex').slice(0, 16);
  return path.posix.join('/tmp', `suite-${uid}`, hash);
}

/** Makes `dir` and its parent 0700, each a real folder of `uid`'s: a link or someone else's folder is refused. */
export async function privateFolder(dir: string, uid: number): Promise<void> {
  for (const folder of [path.dirname(dir), dir]) {
    await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await lstat(folder);
    if (!info.isDirectory() || info.uid !== uid)
      throw sitesError(
        'IO_ERROR',
        `${folder} isn’t a folder of yours alone, so no socket goes there`,
        'spawnFailed',
        'Remove it, then start again.',
      );
    await chmod(folder, 0o700);
  }
}
