import type { DeployHistoryEntry, DeployLogLine, DeployLogRead } from '@suite/contracts';

import { stripAnsi } from './log';

// The Logs tab's lines (deploy Phase 4 plan §3.2) as immutable values: each shown source's newest read, older reads
// above it, followed lines below, at most MAX_SOURCE_LINES; and the rows the view draws, the sources merged by time
// with the server's deploy markers between them. Lines are the server's own text, masked there and by the core: they
// render as text, with ANSI codes, control characters (but tab) and bidi controls stripped once more here.

export interface HeldLine extends DeployLogLine {
  /** Keys the virtualised rows: older reads count down from the first, followed lines up from the last. */
  readonly seq: number;
}

export interface SourceLog {
  readonly lines: readonly HeldLine[];
  /** The byte offset the first held line starts at, to read older lines before it; null once the cap cut the top. */
  readonly from: number | null;
  readonly atStart: boolean;
}

/** What one source holds in the view; older lines go first. */
export const MAX_SOURCE_LINES = 5000;

// Control characters but tab, and the bidi and invisible formatting characters that could make a line read as another.
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const cleanText = (text: string): string => stripAnsi(text).replace(CONTROL, '');

const clean = (line: DeployLogLine): DeployLogLine => ({ ...line, text: cleanText(line.text) });

/** A history entry's free text (who deployed, the branch) is the Server's too. */
const cleanEntry = (entry: DeployHistoryEntry): DeployHistoryEntry => ({
  ...entry,
  by: cleanText(entry.by),
  branch: entry.branch === null ? null : cleanText(entry.branch),
});

const held = (lines: readonly DeployLogLine[], first: number): HeldLine[] =>
  lines.map((line, n) => ({ ...clean(line), seq: first + n }));

export function fromRead(read: DeployLogRead): SourceLog {
  return { lines: held(read.lines, 0), from: read.from, atStart: read.atStart };
}

/** An older read above what the source holds, as much of it as the cap leaves room for. */
export function prependRead(log: SourceLog, read: DeployLogRead, cap = MAX_SOURCE_LINES): SourceLog {
  const room = Math.max(0, cap - log.lines.length);
  const kept = room === 0 ? [] : read.lines.slice(-room);
  const first = (log.lines[0]?.seq ?? 0) - kept.length;
  const lines = [...held(kept, first), ...log.lines];
  if (kept.length === read.lines.length) return { lines, from: read.from, atStart: read.atStart };
  return { lines, from: null, atStart: false };
}

/** Followed lines below, then the oldest dropped down to the cap. */
export function appendLines(
  log: SourceLog,
  lines: readonly DeployLogLine[],
  cap = MAX_SOURCE_LINES,
): SourceLog {
  const next = (log.lines.at(-1)?.seq ?? -1) + 1;
  const all = [...log.lines, ...held(lines, next)];
  if (all.length <= cap) return { ...log, lines: all };
  return { lines: all.slice(-cap), from: null, atStart: false };
}

export const canReadEarlier = (log: SourceLog): boolean => !log.atStart && log.from !== null;

export type LogRow =
  | { kind: 'line'; key: string; source: string; text: string; cut: boolean }
  | { kind: 'marker'; key: string; entry: DeployHistoryEntry; edge: 'started' | 'finished'; at: string };

interface Timed<T> {
  time: number;
  row: T;
}

/** A source's lines with a time each: a line without one (a stack frame) keeps the one before it, or the next. */
function timed(source: string, log: SourceLog): Timed<LogRow>[] {
  const times = log.lines.map((line) => (line.at === null ? Number.NaN : Date.parse(line.at)));
  let last = times.find((time) => !Number.isNaN(time)) ?? Number.NEGATIVE_INFINITY;
  return log.lines.map((line, n) => {
    if (!Number.isNaN(times[n]!)) last = times[n]!;
    return {
      time: last,
      row: { kind: 'line', key: `${source}:${line.seq}`, source, text: line.text, cut: line.cut },
    };
  });
}

/**
 * The markers the view shows, oldest first: every deploy start and finish after the first line's time, and the newest
 * one before it (what was live when that line was written). Without a timed line, the newest marker alone, on top.
 */
function markers(history: readonly DeployHistoryEntry[], since: number): Timed<LogRow>[] {
  const all = history
    .map(cleanEntry)
    .flatMap((entry) =>
      (['started', 'finished'] as const).map((edge) => {
        const at = edge === 'started' ? entry.startedAt : entry.finishedAt;
        const row: LogRow = { kind: 'marker', key: `${entry.deployId}:${edge}`, entry, edge, at };
        return { time: Date.parse(at), row };
      }),
    )
    .filter((marker) => !Number.isNaN(marker.time))
    .sort((a, b) => a.time - b.time);
  if (since === Number.POSITIVE_INFINITY)
    return all.slice(-1).map((marker) => ({ ...marker, time: Number.NEGATIVE_INFINITY }));
  const after = all.findIndex((marker) => marker.time >= since);
  return after === -1 ? all.slice(-1) : all.slice(Math.max(0, after - 1));
}

/** The shown sources merged by time, each in its own order, with the deploy markers between them. */
export function logRows(
  sources: readonly { source: string; log: SourceLog }[],
  history: readonly DeployHistoryEntry[],
): LogRow[] {
  const queues = sources.map(({ source, log }) => timed(source, log)).filter((queue) => queue.length > 0);
  if (queues.length === 0) return [];
  let since = Number.POSITIVE_INFINITY;
  for (const queue of queues)
    for (const { time } of queue) if (Number.isFinite(time) && time < since) since = time;
  // Markers go first, so they come before a line of the same time.
  queues.unshift(markers(history, since));
  const heads = queues.map(() => 0);
  const rows: LogRow[] = [];
  for (;;) {
    let pick = -1;
    for (let n = 0; n < queues.length; n++) {
      const item = queues[n]![heads[n]!];
      if (item !== undefined && (pick === -1 || item.time < queues[pick]![heads[pick]!]!.time)) pick = n;
    }
    if (pick === -1) return rows;
    rows.push(queues[pick]![heads[pick]!]!.row);
    heads[pick] = heads[pick]! + 1;
  }
}
