import type { MonitorLogLevel } from '@suite/contracts';

// Monitor applet design §4.5, Levels: one scale for every kind, 0 debug, 1 info, 2 notice, 3 warning, 4 error,
// 5 critical (crit, alert, emerg, fatal, panic).

const BY_NAME: Readonly<Record<string, MonitorLogLevel>> = {
  debug: 0,
  debg: 0,
  trace: 0,
  trac: 0,
  blat: 0,
  info: 1,
  note: 1,
  log: 1,
  notice: 2,
  system: 2,
  warn: 3,
  warning: 3,
  error: 4,
  erro: 4,
  err: 4,
  severe: 4,
  crit: 5,
  critical: 5,
  alert: 5,
  emerg: 5,
  emergency: 5,
  fatal: 5,
  panic: 5,
};

/** A level's name as a log writes it (`WARNING`, `crit`, `Note`, `DEBUG2`), or `fallback`. */
export function levelByName(name: string, fallback: MonitorLogLevel = 1): MonitorLogLevel {
  const key = name.toLowerCase().replace(/\d$/, '');
  // Own keys only: `level=constructor` in a log line would read Object's own constructor (security review).
  return Object.hasOwn(BY_NAME, key) ? (BY_NAME[key] ?? fallback) : fallback;
}

/** A syslog priority, 0 (emerg) to 7 (debug). */
export const levelOfPriority = (priority: number): MonitorLogLevel =>
  ([5, 5, 5, 4, 3, 2, 1, 0] as const)[priority] ?? 1;

/**
 * A free line's level from its words: the first level written in capitals (`ERROR`, `WARN`), a lowercase one that
 * starts the line before a colon (Go's `panic:`), or a `level=` field. Prose isn't read: "0 errors" stays info.
 */
const WORD =
  /\b(EMERG(?:ENCY)?|ALERT|CRIT(?:ICAL)?|FATAL|PANIC|ERROR|ERR|SEVERE|WARN(?:ING)?|NOTICE|INFO|DEBUG|TRACE)\b|^\s{0,8}(emerg|alert|crit|critical|fatal|panic|error|warn|warning|notice|info|debug):|\blevel=["']?(\w{1,16})/;

export function levelFromWords(text: string): MonitorLogLevel {
  const found = WORD.exec(text);
  return found ? levelByName(found[1] ?? found[2] ?? found[3] ?? '') : 1;
}
