import { constants } from 'node:fs';
import { lstat, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import { readSpool, SPOOL_FILE_MAX_BYTES, type SpoolLine } from './php/line';

// Capture and snapshot design §4.3 item 5, with the #359 review's notes: the hook appends each request's line to
// `<site>/spool/<pid>.ndjson`, opening and closing the file per line. The core takes each such file aside (renamed to
// `<pid>.ndjson.<ms>.taken`, so later lines go to a new file), reads it a second later, when no line can still be
// being written, and deletes it. A line lives on disk unredacted for about a second, in a 0700 folder.
// - The site and spool folders are lstat'ed as well as each file: a link anywhere is never followed, read or deleted.
// - Only `^\d+\.ndjson$` files are taken, and only the core's own taken files are read and deleted.
// - One file at a time, within a byte budget per sweep (16 MiB); the rest wait for the next sweep. A FIFO never blocks:
//   it is opened non-blocking, and refused as a non-file.
// - A file over the budget (or 64 MiB) is deleted unread, and a cut last line is dropped (a taken file never grows, so no partial line
//   is carried over), each counted as dropped.

const SPOOL_FILE = /^\d{1,10}\.ndjson$/;
const TAKEN_FILE = /^\d{1,10}\.ndjson\.(\d{1,16})\.taken$/;
const SETTLE_MS = 1_000;
const BUDGET_BYTES = 16 * 1024 * 1024;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
/** A FIFO in the folder must never block the open: it is then refused by its type, as any other non-file is. */
const NON_BLOCK = constants.O_NONBLOCK ?? 0;

export interface SpoolOptions {
  now: number;
  /** How long a taken file waits before it is read. */
  settleMs?: number;
  /** The bytes one sweep reads at most; a file over it is dropped unread. */
  budgetBytes?: number;
  maxFileBytes?: number;
}

const isRealFolder = async (dir: string): Promise<boolean> =>
  (await lstat(dir).catch(() => null))?.isDirectory() === true;
const isRealFile = async (file: string): Promise<boolean> =>
  (await lstat(file).catch(() => null))?.isFile() === true;

/** One sweep of a site's spool: what it read, and the lines and files it dropped. */
export async function sweepSpool(
  siteDir: string,
  options: SpoolOptions,
): Promise<{ records: SpoolLine[]; dropped: number }> {
  const { now } = options;
  const settle = options.settleMs ?? SETTLE_MS;
  const budget = options.budgetBytes ?? BUDGET_BYTES;
  // A file is read whole in one go: one over the sweep's budget is dropped unread, the first one too.
  const maxFile = Math.min(options.maxFileBytes ?? SPOOL_FILE_MAX_BYTES, budget);
  const spoolDir = path.join(siteDir, 'spool');
  const records: SpoolLine[] = [];
  let dropped = 0;
  if (!(await isRealFolder(siteDir)) || !(await isRealFolder(spoolDir))) return { records, dropped };
  const names = await readdir(spoolDir).catch(() => [] as string[]);

  for (const name of names) {
    const file = path.join(spoolDir, name);
    if (SPOOL_FILE.test(name) && (await isRealFile(file)))
      await rename(file, `${file}.${now}.taken`).catch(() => undefined);
  }

  const due = names
    .flatMap((name) => {
      const takenAt = TAKEN_FILE.exec(name)?.[1];
      return takenAt !== undefined && now - Number(takenAt) >= settle ? [name] : [];
    })
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  let used = 0;
  for (const name of due) {
    const file = path.join(spoolDir, name);
    const handle = await open(file, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK).catch(() => null);
    if (handle === null) continue;
    try {
      const info = await handle.stat();
      if (!info.isFile()) continue;
      if (info.size > maxFile) {
        dropped += 1;
      } else {
        if (used + info.size > budget) break;
        used += info.size;
        const read = readSpool((await handle.readFile()).toString('utf8'));
        records.push(...read.records);
        dropped += read.dropped + (read.rest === '' ? 0 : 1);
      }
    } finally {
      await handle.close();
    }
    await rm(file, { force: true });
  }
  return { records, dropped };
}
