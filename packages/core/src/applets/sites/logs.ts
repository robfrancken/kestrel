import { watch, type FSWatcher } from 'node:fs';
import { appendFile, copyFile, mkdir, open, rm, stat, truncate, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

import {
  SITE_LOG_EVENT_BYTES,
  SITE_LOG_EVENT_LINES,
  SITE_LOG_LINE_BYTES,
  SITE_LOG_PAGE_BYTES,
  type SiteLogLine,
  type SiteLogPage,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { EventBus } from '#core/services';

// Local sites design §5.2 (SITES-4): one log file per process, `<dataDir>/sites/<siteId>/logs/<process>.log`, which
// the child writes itself (stdout and stderr, append mode). Folders are 0700 and files 0600. Past 5 MB the core copies
// the file to `<process>.log.1` and truncates it; the child carries on at the new end. Offsets are byte positions in
// the stream `.log.1` then `.log`, so a rotation or a clear renumbers them and the windows that follow are told to
// start over (`reset`). Lines render as text: colour codes and other control characters are stripped, and a line is
// cut at 8 KB. A log {brand} doesn't write (the Laravel log, §10.4) is an external source: read and followed the same
// way, through the source's own checked open, and never rotated or written here; when it becomes another file (a new
// name, a new inode) or shrinks, its followers start over.

export const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const POLL_MS = 500;
/** At most 10 sites.log events per second per process. */
const EVENT_GAP_MS = 100;
const NEWLINE = 0x0a;

export interface SiteLogsDeps {
  dataDir: string;
  events: Pick<EventBus, 'toOrigin'>;
  /** Test seams. */
  pollMs?: number;
  eventGapMs?: number;
  rotateBytes?: number;
}

/** A log the core only reads (§10.4): the source picks and opens the file each time it is read. */
export interface ExternalLog {
  /** The file as it is now, opened to read; null when there is none that may be read. */
  open(): Promise<OpenLog | null>;
}

export interface OpenLog {
  /** Changes when the log is another file now (a rotation). */
  identity: string;
  size: number;
  /** Bytes [from, to) of the file, fewer when it is shorter now. */
  read(from: number, to: number): Promise<Buffer>;
  close(): Promise<void>;
}

export interface SiteLogs {
  pathOf(siteId: string, key: string): string;
  /** Makes the process key's log `source`, read only: read and follow it as any other. */
  external(siteId: string, key: string, source: ExternalLog): void;
  /** The process's log for a child to write, in append mode; the caller closes it once the child is spawned. */
  open(siteId: string, key: string): Promise<FileHandle>;
  /** Appends a line the core writes itself (the start marker) and sends it to the followers. */
  note(siteId: string, key: string, text: string): Promise<void>;
  /** Whether the process runs: a running process's log is checked for rotation even when nobody follows it. */
  track(siteId: string, key: string, running: boolean): void;
  /** Rotates if due and sends new lines to the followers; `flush` also sends a last line without its newline. */
  poke(siteId: string, key: string, options?: { flush?: boolean }): Promise<void>;
  read(siteId: string, key: string, before: number | undefined, limit: number): Promise<SiteLogPage>;
  follow(siteId: string, key: string, origin: OriginPort): Promise<{ end: number }>;
  unfollow(siteId: string, key: string, origin: OriginPort): void;
  clear(siteId: string, key: string): Promise<void>;
  /** A window went away: its follows end. */
  releaseOrigin(origin: OriginPort): void;
  /** Ends the site's follows and deletes its logs. */
  removeSite(siteId: string): Promise<void>;
  close(): void;
}

interface Tail {
  siteId: string;
  key: string;
  file: string;
  rotated: string;
  /** Set for a log {brand} doesn't write. */
  source: ExternalLog | null;
  /** The external file being followed: another one means the followers start over. */
  identity: string | null;
  /** Bytes of `.log` already sent to the followers. */
  position: number;
  followers: Map<string, OriginPort>;
  /** Followers whose next event says reset. */
  resets: Set<string>;
  running: boolean;
  watcher: FSWatcher | null;
  lastSent: number;
  /** Work on this log runs one task at a time. */
  queue: Promise<void>;
  /** A drain queued that hasn't started yet: a poke now is served by it. */
  waiting: Promise<void> | null;
  flush: boolean;
}

interface RawLine extends SiteLogLine {
  /** The offset after the line and its newline. */
  next: number;
}

/**
 * One look at a log's stream: `base` bytes of the rotated copy, then `size` bytes of the live file. `read` takes stream
 * offsets. An external log has no rotated copy.
 */
interface StreamView {
  base: number;
  size: number;
  identity: string | null;
  read(from: number, to: number): Promise<Buffer>;
  close(): Promise<void>;
}

const EMPTY_VIEW: StreamView = {
  base: 0,
  size: 0,
  identity: null,
  read: () => Promise.resolve(Buffer.alloc(0)),
  close: () => Promise.resolve(),
};

async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

/** Bytes [from, to) of `file`, fewer when it is shorter now. */
async function readRange(file: string, from: number, to: number): Promise<Buffer> {
  if (to <= from) return Buffer.alloc(0);
  let handle: FileHandle;
  try {
    handle = await open(file, 'r');
  } catch {
    return Buffer.alloc(0);
  }
  try {
    const buffer = Buffer.alloc(to - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** How much of a line is decoded: enough for 8 KB of text after colour codes are stripped. */
const LINE_DECODE_BYTES = SITE_LOG_LINE_BYTES * 8;

/** A code point's length in UTF-8. */
const utf8Length = (code: number): number => (code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4);

/** A line as text: no colour codes or control characters (a tab stays), at most 8 KB in UTF-8. */
function lineText(raw: Buffer): string {
  let text = '';
  let bytes = 0;
  for (const char of stripVTControlCharacters(raw.subarray(0, LINE_DECODE_BYTES).toString('utf8'))) {
    const code = char.codePointAt(0)!;
    if (code !== 9 && (code < 32 || code === 127)) continue;
    bytes += utf8Length(code);
    if (bytes > SITE_LOG_LINE_BYTES) break;
    text += char;
  }
  return text;
}

/** The lines of `bytes`, which start at stream offset `base`; a last line without its newline is included. */
function linesOf(bytes: Buffer, base: number): RawLine[] {
  const lines: RawLine[] = [];
  let at = 0;
  while (at < bytes.length) {
    const newline = bytes.indexOf(NEWLINE, at);
    const end = newline < 0 ? bytes.length : newline;
    lines.push({
      offset: base + at,
      text: lineText(bytes.subarray(at, end)),
      next: base + Math.min(end + 1, bytes.length),
    });
    at = end + 1;
  }
  return lines;
}

const textBytes = (line: SiteLogLine): number => Buffer.byteLength(line.text);
const plain = ({ offset, text }: RawLine): SiteLogLine => ({ offset, text });

export function createSiteLogs(deps: SiteLogsDeps): SiteLogs {
  const pollMs = deps.pollMs ?? POLL_MS;
  const gapMs = deps.eventGapMs ?? EVENT_GAP_MS;
  const rotateBytes = deps.rotateBytes ?? LOG_ROTATE_BYTES;
  const tails = new Map<string, Tail>();
  let timer: NodeJS.Timeout | null = null;

  const siteDir = (siteId: string) => path.join(deps.dataDir, 'sites', siteId);
  const logsDir = (siteId: string) => path.join(siteDir(siteId), 'logs');
  const pathOf = (siteId: string, key: string) => path.join(logsDir(siteId), `${key}.log`);
  const ensureDir = (siteId: string) => mkdir(logsDir(siteId), { recursive: true, mode: 0o700 });

  function tailOf(siteId: string, key: string): Tail {
    const id = `${siteId}/${key}`;
    let tail = tails.get(id);
    if (!tail) {
      const file = pathOf(siteId, key);
      tail = {
        siteId,
        key,
        file,
        rotated: `${file}.1`,
        source: null,
        identity: null,
        position: 0,
        followers: new Map(),
        resets: new Set(),
        running: false,
        watcher: null,
        lastSent: 0,
        queue: Promise.resolve(),
        waiting: null,
        flush: false,
      };
      tails.set(id, tail);
    }
    return tail;
  }

  const live = (tail: Tail) => tail.running || tail.followers.size > 0;

  async function viewOf(tail: Tail): Promise<StreamView> {
    if (tail.source !== null) {
      const log = await tail.source.open();
      if (log === null) return EMPTY_VIEW;
      return {
        base: 0,
        size: log.size,
        identity: log.identity,
        read: (from, to) => log.read(from, to),
        close: () => log.close(),
      };
    }
    const [base, size] = await Promise.all([sizeOf(tail.rotated), sizeOf(tail.file)]);
    const parts = [
      { file: tail.rotated, start: 0, end: base },
      { file: tail.file, start: base, end: base + size },
    ];
    return {
      base,
      size,
      identity: null,
      read: async (from, to) =>
        Buffer.concat(
          await Promise.all(
            parts.map(({ file, start, end }) =>
              readRange(file, Math.max(from, start) - start, Math.min(to, end) - start),
            ),
          ),
        ),
      close: () => Promise.resolve(),
    };
  }

  /** The poll runs while some log is live; fs.watch makes following quicker where it works. */
  function syncTimer(): void {
    const any = [...tails.values()].some(live);
    if (any && timer === null) {
      timer = setInterval(() => {
        for (const tail of tails.values()) if (live(tail)) void poke(tail.siteId, tail.key);
      }, pollMs);
      timer.unref();
    } else if (!any && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function syncWatcher(tail: Tail): void {
    // An external log's file changes its name: the poll follows it.
    if (tail.followers.size === 0 || tail.source !== null) {
      tail.watcher?.close();
      tail.watcher = null;
      return;
    }
    if (tail.watcher !== null) return;
    try {
      tail.watcher = watch(path.dirname(tail.file), (_event, name) => {
        if (name === null || name === path.basename(tail.file)) void poke(tail.siteId, tail.key);
      });
      tail.watcher.on('error', () => {
        tail.watcher?.close();
        tail.watcher = null;
      });
      tail.watcher.unref();
    } catch {
      // The poll still runs.
    }
  }

  function serial(tail: Tail, task: () => Promise<void>): Promise<void> {
    const run = tail.queue.then(task);
    tail.queue = run.catch(() => undefined);
    return run;
  }

  function send(tail: Tail, lines: SiteLogLine[], end: number): void {
    tail.lastSent = Date.now();
    for (const origin of tail.followers.values()) {
      const reset = tail.resets.delete(origin.id);
      deps.events.toOrigin(origin, 'sites.log', {
        siteId: tail.siteId,
        process: tail.key,
        lines,
        end,
        reset,
      });
    }
  }

  const markResets = (tail: Tail) => {
    for (const id of tail.followers.keys()) tail.resets.add(id);
  };

  async function rotateIfDue(tail: Tail): Promise<void> {
    if (tail.source !== null || (await sizeOf(tail.file)) <= rotateBytes) return;
    await copyFile(tail.file, tail.rotated);
    await truncate(tail.file, 0);
    tail.position = 0;
    markResets(tail);
  }

  /** Sends what the followers haven't had yet, in events of at most 64 KB and 1,000 lines. */
  async function drain(tail: Tail): Promise<void> {
    const flush = tail.flush;
    tail.flush = false;
    for (;;) {
      // Checked before every event: a process that writes faster than its followers read still rotates.
      await rotateIfDue(tail);
      if (tail.followers.size === 0) return;
      const view = await viewOf(tail);
      let chunk: Buffer;
      try {
        const { base, size } = view;
        if (view.identity !== tail.identity) {
          // Another file now: its followers start over, at its top unless it is bigger than a page.
          tail.identity = view.identity;
          tail.position = size > SITE_LOG_PAGE_BYTES ? await nextLineAt(view) : 0;
          markResets(tail);
        } else if (size < tail.position) {
          // Truncated by someone else: start over from the top.
          tail.position = 0;
          markResets(tail);
        }
        if (size === tail.position) return;
        chunk = await view.read(
          base + tail.position,
          base + Math.min(size, tail.position + SITE_LOG_EVENT_BYTES),
        );
      } finally {
        await view.close();
      }
      const base = view.base;
      const newline = chunk.lastIndexOf(NEWLINE);
      // A line still being written waits for its newline, unless it can't fit one event or its process is gone.
      const whole =
        newline >= 0 ? newline + 1 : chunk.length >= SITE_LOG_EVENT_BYTES || flush ? chunk.length : 0;
      if (whole === 0) return;
      const lines: RawLine[] = [];
      let bytes = 0;
      for (const line of linesOf(chunk.subarray(0, whole), base + tail.position)) {
        if (lines.length === SITE_LOG_EVENT_LINES || bytes + textBytes(line) > SITE_LOG_EVENT_BYTES) break;
        bytes += textBytes(line);
        lines.push(line);
      }
      const wait = tail.lastSent + gapMs - Date.now();
      if (wait > 0) await delay(wait);
      tail.position = lines.at(-1)!.next - base;
      send(tail, lines.map(plain), base + tail.position);
    }
  }

  function poke(siteId: string, key: string, options: { flush?: boolean } = {}): Promise<void> {
    const tail = tailOf(siteId, key);
    if (options.flush) tail.flush = true;
    if (tail.waiting) return tail.waiting;
    const run = serial(tail, () => {
      tail.waiting = null;
      return drain(tail);
    });
    tail.waiting = run;
    return run;
  }

  /** Where the next whole line starts in the live file: its end, or just after its last newline. */
  async function nextLineAt(view: StreamView): Promise<number> {
    const { base, size } = view;
    const from = Math.max(0, size - SITE_LOG_EVENT_BYTES);
    const newline = (await view.read(base + from, base + size)).lastIndexOf(NEWLINE);
    return newline < 0 ? (from > 0 ? size : 0) : from + newline + 1;
  }

  return {
    pathOf,

    external(siteId, key, source) {
      tailOf(siteId, key).source = source;
    },

    async open(siteId, key) {
      await ensureDir(siteId);
      return open(pathOf(siteId, key), 'a', 0o600);
    },

    async note(siteId, key, text) {
      await ensureDir(siteId);
      await appendFile(pathOf(siteId, key), `${text}\n`, { mode: 0o600 });
      await poke(siteId, key);
    },

    track(siteId, key, running) {
      tailOf(siteId, key).running = running;
      syncTimer();
    },

    poke,

    async read(siteId, key, before, limit) {
      const view = await viewOf(tailOf(siteId, key));
      const { base, size } = view;
      const until = Math.min(before ?? base + size, base + size);
      const from = Math.max(0, until - SITE_LOG_PAGE_BYTES);
      // One byte more than the page, to tell whether `from` starts a line.
      const lead = from > 0 ? 1 : 0;
      let window: Buffer;
      try {
        window = await view.read(from - lead, until);
      } finally {
        await view.close();
      }
      let bytes = window.subarray(lead);
      let start = from;
      if (lead === 1 && window[0] !== NEWLINE) {
        // The window starts inside a line: it belongs to the next page, unless it is all there is.
        const newline = bytes.indexOf(NEWLINE);
        if (newline >= 0) {
          bytes = bytes.subarray(newline + 1);
          start += newline + 1;
        }
      }
      const lines: RawLine[] = [];
      let total = 0;
      for (const line of linesOf(bytes, start).reverse()) {
        if (lines.length === limit || total + textBytes(line) > SITE_LOG_PAGE_BYTES) break;
        total += textBytes(line);
        lines.unshift(line);
      }
      return {
        lines: lines.map(plain),
        start: lines[0]?.offset ?? until,
        end: lines.at(-1)?.next ?? until,
        rotated: base > 0,
      };
    },

    async follow(siteId, key, origin) {
      const tail = tailOf(siteId, key);
      // What the windows already following haven't had yet goes to them, not to this one.
      await poke(siteId, key);
      let base: number;
      if (tail.followers.size === 0) {
        const view = await viewOf(tail);
        try {
          tail.position = await nextLineAt(view);
          tail.identity = view.identity;
          base = view.base;
        } finally {
          await view.close();
        }
      } else base = tail.source === null ? await sizeOf(tail.rotated) : 0;
      tail.followers.set(origin.id, origin);
      syncWatcher(tail);
      syncTimer();
      return { end: base + tail.position };
    },

    unfollow(siteId, key, origin) {
      const tail = tailOf(siteId, key);
      tail.followers.delete(origin.id);
      tail.resets.delete(origin.id);
      syncWatcher(tail);
      syncTimer();
    },

    clear(siteId, key) {
      const tail = tailOf(siteId, key);
      return serial(tail, async () => {
        await rm(tail.rotated, { force: true });
        await truncate(tail.file, 0).catch(() => undefined);
        tail.position = 0;
        markResets(tail);
        send(tail, [], 0);
      });
    },

    releaseOrigin(origin) {
      for (const tail of tails.values()) {
        tail.followers.delete(origin.id);
        tail.resets.delete(origin.id);
        syncWatcher(tail);
      }
      syncTimer();
    },

    async removeSite(siteId) {
      for (const [id, tail] of tails)
        if (tail.siteId === siteId) {
          tail.watcher?.close();
          tails.delete(id);
        }
      syncTimer();
      await rm(siteDir(siteId), { recursive: true, force: true });
    },

    close() {
      for (const tail of tails.values()) tail.watcher?.close();
      tails.clear();
      syncTimer();
    },
  };
}
