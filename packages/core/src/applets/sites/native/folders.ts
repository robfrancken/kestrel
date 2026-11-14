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

/** The longest Unix socket path this OS takes: sun_path less its NUL. */
export const socketPathMax = (platform: NodeJS.Platform): number =>
  SOCKET_PATH_MAX[platform] ?? SOCKET_PATH_MAX_ELSEWHERE;

/** The user {brand} runs as, whose own the private folders must be; -1 where the OS has no uid (Windows). */
export const ownerUid = (): number => process.getuid?.() ?? -1;
/** The longest socket name a kind makes in its run folder: `.s.PGSQL.65535`, `mariadbd.sock`. */
const SOCKET_NAME_MAX = 16;

/**
 * The instance's run folder `run`, or a short one where a socket in `run` would pass the OS's limit: under the
 * session's XDG_RUNTIME_DIR on Linux (the user's own, cleared at logout; review of #355) when it has one short enough,
 * else /tmp/suite-<uid>/.
 */
export function runFolder(
  run: string,
  platform: NodeJS.Platform,
  uid: number,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') return run;
  const max = socketPathMax(platform);
  const fits = (folder: string) => Buffer.byteLength(folder) + 1 + SOCKET_NAME_MAX <= max;
  if (fits(run)) return run;
  const hash = createHash('sha256').update(run).digest('hex').slice(0, 16);
  const xdg = env['XDG_RUNTIME_DIR'];
  if (platform === 'linux' && xdg !== undefined && path.posix.isAbsolute(xdg)) {
    const short = path.posix.join(xdg, 'suite', hash);
    if (fits(short)) return short;
  }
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
