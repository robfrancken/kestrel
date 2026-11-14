import type { SourceCursor } from '../seams';
import type { DockerState, FileState, JournalState } from './types';
import {
  CONTAINER_PATTERN,
  CURSOR_PATTERN,
  isPlainAbsolute,
  MONITOR_ROOT_LOGS,
  SOURCE_ID_PATTERN,
  UNIT_PATTERN,
} from './values';

// A cycle's plan (monitor applet design §4.4 "Log chunks"): the service's sources and the cursors it kept, checked
// and sorted into what the script reads. A cursor is this reader's own JSON; one that isn't a cursor this reader
// wrote starts the source again, as a first read (a backfill of its last 256 KiB, §4.11). A file is read as the login
// when its path is plain (no `..`, no shell characters); as root only in root's fixed log folders, never a path the
// user added. Anything else is refused: listed `unusualPath`, never read.

/** The journal source that holds the kernel's warnings; the others are each a unit's. */
export const KERNEL_LOCATOR = 'kernel';

export interface PlannedFile {
  id: string;
  path: string;
  root: boolean;
  envFile: string | null;
  /** No cursor yet: a backfill of the file's last 256 KiB. */
  fresh: boolean;
  offset: number;
  inode: string;
}

export interface CyclePlan {
  files: PlannedFile[];
  /** The units' journal sources by unit, their set (sorted) and the cursor kept for that set, if any. */
  journal: { ids: Map<string, string>; units: string[]; cursor: string | null };
  kernel: { id: string; cursor: string | null } | null;
  docker: { id: string; container: string; since: number | null }[];
  /** Sources this reader won't read, by id. */
  refused: string[];
  /** Files a root login would read as root that aren't root's own: never read (a link could point anywhere). */
  unsafe: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function fileState(cursor: unknown): FileState | null {
  if (!isRecord(cursor)) return null;
  const { offset, inode } = cursor;
  return typeof offset === 'number' &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    typeof inode === 'string' &&
    /^\d{1,20}$/.test(inode)
    ? { offset, inode }
    : null;
}

function journalState(cursor: unknown): JournalState | null {
  if (!isRecord(cursor)) return null;
  const { cursor: at, units } = cursor;
  return typeof at === 'string' && CURSOR_PATTERN.test(at) && typeof units === 'string'
    ? { cursor: at, units }
    : null;
}

function dockerState(cursor: unknown): DockerState | null {
  if (!isRecord(cursor)) return null;
  const { since } = cursor;
  return typeof since === 'number' && Number.isSafeInteger(since) && since >= 0 ? { since } : null;
}

/** An app's `.env`, for a log under its `storage/logs`: the live release's (a deploy's links to shared/.env). */
export function envFor(path: string): string | null {
  const at = path.indexOf('/storage/logs/');
  return at > 0 ? `${path.slice(0, at)}/.env` : null;
}

/**
 * The cycle's reads. `rootLogin`: the login is root, so a file that isn't one of root's own logs (an app's, one a user
 * added) would be read as root, through any link in its folders: it is refused instead, as the shared readers do.
 */
export function planCycle(sources: readonly SourceCursor[], rootLogin = false): CyclePlan {
  const plan: CyclePlan = {
    files: [],
    journal: { ids: new Map(), units: [], cursor: null },
    kernel: null,
    docker: [],
    refused: [],
    unsafe: [],
  };
  const journalCursors: (JournalState | null)[] = [];
  for (const { source, cursor } of sources) {
    const { id, origin, locator, root } = source;
    if (!SOURCE_ID_PATTERN.test(id)) {
      plan.refused.push(id);
      continue;
    }
    if (origin === 'file') {
      if (rootLogin && !root) {
        plan.unsafe.push(id);
        continue;
      }
      const usable = isPlainAbsolute(locator) && (!root || MONITOR_ROOT_LOGS.test(locator));
      if (!usable) {
        plan.refused.push(id);
        continue;
      }
      const state = fileState(cursor);
      plan.files.push({
        id,
        path: locator,
        root,
        envFile: root ? null : envFor(locator),
        fresh: state === null,
        offset: state?.offset ?? 0,
        inode: state?.inode ?? '',
      });
    } else if (origin === 'journal') {
      if (locator === KERNEL_LOCATOR) plan.kernel = { id, cursor: journalState(cursor)?.cursor ?? null };
      else if (UNIT_PATTERN.test(locator) && !plan.journal.ids.has(locator)) {
        plan.journal.ids.set(locator, id);
        journalCursors.push(journalState(cursor));
      } else plan.refused.push(id);
    } else if (CONTAINER_PATTERN.test(locator)) {
      plan.docker.push({ id, container: locator, since: dockerState(cursor)?.since ?? null });
    } else plan.refused.push(id);
  }
  plan.journal.units = [...plan.journal.ids.keys()].sort();
  const set = plan.journal.units.join(' ');
  // The cursor counts only for the set it was taken for; a source added or gone starts the set again.
  plan.journal.cursor = journalCursors.every((state) => state?.units === set)
    ? (journalCursors.find((state) => state !== null)?.cursor ?? null)
    : null;
  return plan;
}
