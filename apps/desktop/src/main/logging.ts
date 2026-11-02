import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

import { isSecretKeyName } from '@suite/contracts';

// Main-process logs (WP 1.8 item 11, spec 01 §4.10): JSON lines in `<dataDir>/logs/main.log`, rotated at 5 MB with
// 5 files kept, redacted with the same rules as the core's logger. The core gets the path for diagnostics.

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];
const RANK: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
const SECRET_KEY = /pass(word|phrase)?|secret|token|private.?key|ciphertext|plaintext|credential/i;
const URL_CREDENTIALS = /(\/\/[^/\s:@]+):[^@\s/]*@/g;

/** Scrubs secret-named fields (SECRET_KEY, or isSecretKeyName's `apiKey`, `authorization`…) and URL passwords. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(URL_CREDENTIALS, '$1:[redacted]@');
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) || isSecretKeyName(key) ? '[redacted]' : redact(item, depth + 1),
    ]),
  );
}

export interface MainLogger {
  readonly file: string;
  error(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  debug(message: string, fields?: Record<string, unknown>): void;
}

export function createMainLogger(options: {
  logsDir: string;
  level: LogLevel;
  maxBytes?: number;
  maxFiles?: number;
  now?: () => string;
}): MainLogger {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 5;
  const now = options.now ?? (() => new Date().toISOString());
  const file = path.join(options.logsDir, 'main.log');
  const numbered = (n: number): string => path.join(options.logsDir, `main.${n}.log`);
  try {
    mkdirSync(options.logsDir, { recursive: true });
  } catch {
    // Writes fail silently below; the app runs without logs.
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
      // Logging must never take the app down.
    }
  };

  return {
    file,
    error: (message, fields) => write('error', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    info: (message, fields) => write('info', message, fields),
    debug: (message, fields) => write('debug', message, fields),
  };
}
