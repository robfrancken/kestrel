import type { BigIntStats } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { SITE_LOG_PAGE_BYTES } from '@suite/contracts';

import { identityFrom } from '#core/files/identity';
import { openNoFollow } from '#core/files/read';
import type { ExternalLog, OpenLog } from './logs';

// Local sites design §10.4 (SITES-13): the Laravel log, the reserved process key `app` on a Laravel site. It is the
// project's own file, and the project may be a pull request from a fork, so it is only read, and only the file it
// claims to be: the newest by modification time of storage/logs/laravel.log and the daily channel's latest
// laravel-YYYY-MM-DD.log, picked again on every read. storage/logs must really be the site's (its real path is
// <root>/storage/logs), the file must be a regular file and no link (lstat), it is opened without following a link and
// without blocking (O_NOFOLLOW, O_NONBLOCK), and the handle must be the file lstat saw. A FIFO, socket, device, link
// or folder there is no log. Reads are capped at a page; nothing is copied into the data folder or logged.

const SINGLE = 'laravel.log';
const DAILY = /^laravel-\d{4}-\d{2}-\d{2}\.log$/;
/** One read is at most a page and the byte before it (logs.ts reads no more). */
const MAX_READ = SITE_LOG_PAGE_BYTES + 1;

/**
 * What the log is, as stat or lstat reports it (it changes when the log rotates): its device, inode and birth time;
 * where the file system has no inode numbers (FAT, some network shares), its device and birth time, so the log still
 * opens there with every other check kept.
 */
export const logIdentity = (info: BigIntStats): string =>
  identityFrom(info) ?? `${info.dev}:0:${info.birthtimeNs}`;

/** The log's folder as its real path, when it is the site's own storage/logs; null else. */
async function logsFolder(root: string): Promise<string | null> {
  try {
    const [base, folder] = await Promise.all([realpath(root), realpath(path.join(root, 'storage', 'logs'))]);
    return folder === path.join(base, 'storage', 'logs') ? folder : null;
  } catch {
    return null;
  }
}

/** laravel.log and the daily channel's latest file (its name sorts by date): the candidates, by name. */
async function candidates(folder: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const daily = names.filter((name) => DAILY.test(name)).sort();
  return [...(names.includes(SINGLE) ? [SINGLE] : []), ...daily.slice(-1)];
}

/** The newest candidate that is a regular file, as lstat sees it (a link is never one). */
async function newest(folder: string): Promise<{ name: string; seen: BigIntStats } | null> {
  let best: { name: string; seen: BigIntStats } | null = null;
  for (const name of await candidates(folder)) {
    const seen = await lstat(path.join(folder, name), { bigint: true }).catch(() => null);
    if (seen?.isFile() && (best === null || seen.mtimeNs > best.seen.mtimeNs)) best = { name, seen };
  }
  return best;
}

export function laravelLog(root: string): ExternalLog {
  return {
    async open(): Promise<OpenLog | null> {
      const folder = await logsFolder(root);
      if (folder === null) return null;
      const picked = await newest(folder);
      if (picked === null) return null;
      const file = await openNoFollow(path.join(folder, picked.name)).catch(() => null);
      if (file === null) return null;
      try {
        const info = await file.stat({ bigint: true });
        const identity = logIdentity(info);
        // Swapped since lstat looked (a link, a FIFO, another file): not the log.
        if (!info.isFile() || identity !== logIdentity(picked.seen)) {
          await file.close();
          return null;
        }
        const size = Number(info.size);
        return {
          identity: `${picked.name}:${identity}`,
          size,
          async read(from, to) {
            const end = Math.min(to, size, from + MAX_READ);
            if (end <= from) return Buffer.alloc(0);
            const buffer = Buffer.alloc(end - from);
            const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
            return buffer.subarray(0, bytesRead);
          },
          close: () => file.close(),
        };
      } catch {
        await file.close();
        return null;
      }
    },
  };
}
