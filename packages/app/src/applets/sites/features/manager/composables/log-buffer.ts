import type { SiteLogLine, SiteLogPage } from '@suite/contracts';

// The Logs tab's lines (local sites design §5.2, §11.1) as immutable values: the newest page, older pages read above
// it, followed lines appended below. Offsets are byte positions in the process's log, so they key the virtualised rows
// and tell a line already read from one that is new.

export interface LogView {
  readonly lines: readonly SiteLogLine[];
  /** Offset of the first line held. */
  readonly start: number;
  /** Offset just after the last line held: where followed lines carry on. */
  readonly end: number;
  /** Lines before `start` can be read (`sites.logs.read` with `before: start`). */
  readonly older: boolean;
}

/** What one window holds of one log; older lines go first and can be read again. */
export const MAX_LOG_LINES = 20_000;

export const EMPTY_LOG: LogView = Object.freeze({ lines: [], start: 0, end: 0, older: false });

export function fromPage(page: SiteLogPage): LogView {
  return { lines: page.lines, start: page.start, end: page.end, older: page.start > 0 };
}

/** An older page above what the view holds, as much of it as the cap leaves room for. */
export function prependPage(view: LogView, page: SiteLogPage, cap = MAX_LOG_LINES): LogView {
  const before = page.lines.filter((line) => line.offset < view.start);
  const room = Math.max(0, cap - view.lines.length);
  const kept = room === 0 ? [] : before.slice(-room);
  if (kept.length === before.length)
    return { ...view, lines: [...kept, ...view.lines], start: page.start, older: page.start > 0 };
  return { ...view, lines: [...kept, ...view.lines], start: kept[0]?.offset ?? view.start, older: true };
}

/** Followed lines past the view's end, then the oldest dropped down to the cap. */
export function appendLines(
  view: LogView,
  lines: readonly SiteLogLine[],
  end: number,
  cap = MAX_LOG_LINES,
): LogView {
  const all = [...view.lines, ...lines.filter((line) => line.offset >= view.end)];
  if (all.length <= cap) return { ...view, lines: all, end: Math.max(view.end, end) };
  const kept = all.slice(-cap);
  return { lines: kept, start: kept[0]?.offset ?? end, end: Math.max(view.end, end), older: true };
}

/** Whether the view is scrolled to its end, give or take a few pixels: Follow stays on there and pauses above it. */
export function atBottom(el: { scrollTop: number; clientHeight: number; scrollHeight: number }): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
}

/** Whether a log line reads as an error (UI design pass v2, board OutLogs): a log level, an exception or a 5xx response. */
export const isErrorLine = (text: string): boolean =>
  /\b(?:ERROR|CRITICAL|ALERT|EMERGENCY)\b|\bFatal error\b|\bException\b|\s5\d\d\s/.test(text);

/** The lines that contain the filter's text, ignoring case; every line for an empty filter. */
export function filterLines<T extends { text: string }>(lines: readonly T[], filter: string): readonly T[] {
  const wanted = filter.trim().toLowerCase();
  return wanted === '' ? lines : lines.filter((line) => line.text.toLowerCase().includes(wanted));
}
