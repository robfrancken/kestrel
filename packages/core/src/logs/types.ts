import type { MonitorLogKind, MonitorLogLevel } from '@suite/contracts';

// Monitor applet design §4.5 and §7 (WP 16.4): the log pipeline's seam. Pure functions, no I/O, applet-free, so
// {applet.sites} can parse a local Laravel log with them later. The text is a server's: untrusted, read as data only.

export interface ParseContext {
  /** When the chunk was read (ISO 8601): a line without a time gets it, and a syslog line without a year its year. */
  readAt: string;
  /** The server's offset east of UTC from the cycle's `date`, for a time written without one. */
  offsetMinutes: number;
  /** The app's folder on the server, when the source belongs to one. */
  appRoot: string | null;
  /** A Docker source's image (`nginx:1.27`, `postgres:16`): it picks the inner parser. */
  image?: string | null;
}

/** One frame of a PHP stack trace: where the call was made, and what it called. */
export interface StackFrame {
  file: string | null;
  line: number | null;
  call: string | null;
}

/** A Laravel exception or a PHP fatal error, with the frames that led to it. */
export interface LoggedException {
  class: string;
  message: string;
  file: string | null;
  line: number | null;
  frames: StackFrame[];
}

/** An access line's request, for the per-minute metrics and a 5xx line's group. */
export interface AccessFacts {
  address: string;
  method: string;
  /** The path and its query, as requested. */
  path: string;
  status: number;
  bytes: number | null;
  referer: string | null;
  agent: string | null;
  /** `$request_time` when it ends the line. */
  seconds: number | null;
}

/** The parts nginx's error log puts after the message. */
export interface NginxErrorFacts {
  client: string | null;
  server: string | null;
  request: string | null;
  upstream: string | null;
}

/** sshd's accepted, failed and invalid-user lines. */
export interface SshEvent {
  outcome: 'accepted' | 'failed' | 'invalidUser';
  user: string;
  address: string;
  method: string | null;
}

export interface ParsedEntry {
  /** ISO 8601 in UTC. */
  at: string;
  /** The line had no time of its own: `at` is when it was read. */
  approx: boolean;
  level: MonitorLogLevel;
  /** The entry's first line. */
  message: string;
  /** The lines after it (a stack trace, a statement, a JSON context), or null. */
  detail: string | null;
  /** Who wrote it: a unit, a syslog tag, a Supervisor program, a PHP-FPM pool or a job class. */
  unit: string | null;
  access?: AccessFacts;
  nginx?: NginxErrorFacts;
  exception?: LoggedException;
  ssh?: SshEvent;
  /** The journal's cursor, for the next read's `--after-cursor`. */
  cursor?: string;
}

/**
 * A multi-line entry still open at the end of a chunk, carried into the next (plain data, so it can be kept between
 * cycles). Parsing an empty text ends it: the log was quiet for a whole cycle.
 */
export interface ParserCarry {
  kind: MonitorLogKind;
  entry: ParsedEntry;
  lines: number;
}

/** An error's group (MON-12). */
export interface Fingerprint {
  /** The first 32 hex characters of a SHA-256 over the kind and the normalized parts. */
  key: string;
  title: string;
  /** `file:line` of the first in-app frame, without the release folder. */
  culprit: string | null;
  /** The release folder's id, when the in-app path holds one. */
  release: string | null;
}

export interface LogPipeline {
  parse(
    kind: MonitorLogKind,
    text: string,
    carry: ParserCarry | null,
    ctx: ParseContext,
  ): { entries: ParsedEntry[]; carry: ParserCarry | null };
  redact(entry: ParsedEntry, kind: MonitorLogKind): ParsedEntry;
  fingerprint(entry: ParsedEntry, kind: MonitorLogKind, appRoot: string | null): Fingerprint | null;
}
