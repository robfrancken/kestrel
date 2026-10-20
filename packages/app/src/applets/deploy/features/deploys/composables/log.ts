// The run tab's log (deploy applet design §3.4 "Output volume", §4.1 "Log") as an immutable value: whole lines and the
// unfinished last one, ANSI codes stripped (Phase 1), at most the newest MAX_RUN_LOG_LINES. The full log stays on the
// server. Its text is the server's own output, masked there and by the core: it renders as text, and is never logged.

export interface RunLog {
  readonly lines: readonly string[];
  /** Text after the last line end, shown as the last line until its end arrives. */
  readonly partial: string;
  /** Lines dropped above the cap. */
  readonly dropped: number;
  /** The number of the first line held (0-based), which keys the virtualised rows. */
  readonly first: number;
}

export const MAX_RUN_LOG_LINES = 10_000;

export const EMPTY_RUN_LOG: RunLog = Object.freeze({ lines: [], partial: '', dropped: 0, first: 0 });

// CSI sequences (colours, cursor moves, erase) and OSC sequences (titles, links), as terminals send them.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export const stripAnsi = (text: string): string => text.replace(ANSI, '');

export function appendLog(log: RunLog, text: string, cap = MAX_RUN_LOG_LINES): RunLog {
  const parts = (log.partial + stripAnsi(text)).split(/\r\n|\r|\n/);
  const partial = parts.pop() ?? '';
  const all = [...log.lines, ...parts];
  if (all.length <= cap) return { ...log, lines: all, partial };
  const over = all.length - cap;
  return { lines: all.slice(over), partial, dropped: log.dropped + over, first: log.first + over };
}

/** What Copy puts on the clipboard: every line held, the unfinished one too. */
export const logText = (log: RunLog): string =>
  log.partial === '' ? log.lines.join('\n') : [...log.lines, log.partial].join('\n');
