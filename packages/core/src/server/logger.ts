import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

import { isSecretKeyName, SECRET_NAME_PATTERN } from '@suite/contracts';

import type { Logger } from '../services';
import { JWT, REDACTED } from '../util/redact';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const RANK: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
const URL_CREDENTIALS = /(\/\/[^/\s:@]+):[^@\s/]*@/g;
/** A token in a URL's query string: libSQL's `?authToken=` (WP 5.7), and the usual OAuth names. */
const URL_TOKEN = /([?&](?:authToken|token|access_token)=)[^&#\s]*/gi;
/** A presigned AWS URL's secret parts, in a query string or not: an RDS IAM token (WP 5.19). */
const AMZ_SECRET = /((?<![A-Za-z0-9_-])X-Amz-(?:Signature|Security-Token|Credential)=)[^&#\s"']*/gi;

/**
 * Scrubs secrets from log fields (spec 01 §4.10): secret-named keys, passwords and tokens inside connection URLs, a
 * presigned AWS URL's secret parts and a JWT anywhere in a string (WP 5.19). A key is secret-named by
 * SECRET_NAME_PATTERN or by isSecretKeyName, which also knows `apiKey` and `authorization` (WP 5.16): the pattern
 * itself stays as it is, since pre-connect variables are checked against it.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string')
    return value
      .replace(URL_CREDENTIALS, '$1:[redacted]@')
      .replace(URL_TOKEN, '$1[redacted]')
      .replace(AMZ_SECRET, '$1[redacted]')
      .replace(JWT, REDACTED);
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_NAME_PATTERN.test(key) || isSecretKeyName(key) ? '[redacted]' : redact(item, depth + 1),
    ]),
  );
}

export interface FileLoggerOptions {
  logsDir: string;
  level: LogLevel;
  /** Default 'core.log'. */
  fileName?: string;
  /** Rotate when the file would pass this size. Default 5 MB. */
  maxBytes?: number;
  /** Files kept, counting the current one. Default 5. */
  maxFiles?: number;
  now?: () => string;
}

/**
 * JSON-lines logs in `logsDir`, rotated at 5 MB with 5 files kept (spec 01 §4.10). Writing never throws: a full
 * disk must not take the core down.
 */
export function createFileLogger(options: FileLoggerOptions): Logger {
  const fileName = options.fileName ?? 'core.log';
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 5;
  const now = options.now ?? (() => new Date().toISOString());
  const file = path.join(options.logsDir, fileName);
  const numbered = (n: number): string => path.join(options.logsDir, fileName.replace(/\.log$/, `.${n}.log`));
  try {
    mkdirSync(options.logsDir, { recursive: true });
  } catch {
    // Reported by the first write failing silently; the core still runs without logs.
  }

  const rotate = (): void => {
    rmSync(numbered(maxFiles - 1), { force: true });
    for (let n = maxFiles - 2; n >= 1; n--)
      if (existsSync(numbered(n))) renameSync(numbered(n), numbered(n + 1));
    renameSync(file, numbered(1));
  };

  const write = (level: LogLevel, message: string, fields?: Record<string, unknown>): void => {
    if (RANK[level] > RANK[options.level]) return;
    const line = `${JSON.stringify({ time: now(), level, msg: redact(message), ...(redact(fields ?? {}) as object) })}\n`;
    try {
      if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) rotate();
      appendFileSync(file, line);
    } catch {
      // Logging must never crash the core (see above).
    }
  };

  return {
    error: (message, fields) => write('error', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    info: (message, fields) => write('info', message, fields),
    debug: (message, fields) => write('debug', message, fields),
  };
}

/** A logger that drops everything, for tests. */
export const silentLogger: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};
