import { suiteError, isSuiteError, type SuiteErrorCode, type SuiteErrorException } from '@suite/contracts';

// Native errors → SuiteError (spec 02 §3, WP 1.1 item 6). Messages are the server's or the socket's own text, which
// never contains the password.

/** The fields a server ErrorResponse carries (pg's DatabaseError), or a Node socket error's `code`. */
interface NativeError {
  message?: unknown;
  code?: unknown;
  detail?: unknown;
  hint?: unknown;
  position?: unknown;
}

const SQLSTATE_CODES: Record<string, SuiteErrorCode> = {
  '28P01': 'AUTH_FAILED',
  '28000': 'AUTH_FAILED',
  '3D000': 'DATABASE_NOT_FOUND',
  '25006': 'READ_ONLY_VIOLATION',
};

const SOCKET_CODES: Record<string, SuiteErrorCode> = {
  ECONNREFUSED: 'CONNECTION_REFUSED',
  ENOTFOUND: 'CONNECTION_REFUSED',
  EAI_AGAIN: 'CONNECTION_REFUSED',
  EHOSTUNREACH: 'CONNECTION_REFUSED',
  ENETUNREACH: 'CONNECTION_REFUSED',
  ENOENT: 'CONNECTION_REFUSED',
  ETIMEDOUT: 'CONNECTION_TIMEOUT',
  ECONNRESET: 'CONNECTION_LOST',
  EPIPE: 'CONNECTION_LOST',
};

const RETRYABLE: ReadonlySet<SuiteErrorCode> = new Set([
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
]);

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function isTlsError(code: string | undefined, message: string): boolean {
  if (code && (/^ERR_(TLS|SSL)_/.test(code) || /CERT|SIGNATURE|ISSUER/.test(code))) return true;
  return /SSL connection|certificate|TLS|self[- ]signed/i.test(message);
}

/** Errors raised while connecting or by a broken connection. */
export function mapConnectionError(error: unknown): SuiteErrorException {
  if (isSuiteError(error)) return error as SuiteErrorException;
  const native = (typeof error === 'object' && error !== null ? error : {}) as NativeError;
  const message = text(native.message) ?? 'The connection to the server failed.';
  const code = text(native.code);
  let mapped: SuiteErrorCode | undefined = code ? (SQLSTATE_CODES[code] ?? SOCKET_CODES[code]) : undefined;
  if (!mapped && isTlsError(code, message)) mapped = 'TLS_ERROR';
  if (!mapped && /timeout expired|timed out/i.test(message)) mapped = 'CONNECTION_TIMEOUT';
  if (!mapped && /Connection terminated|terminating connection|ended/i.test(message))
    mapped = 'CONNECTION_LOST';
  if (!mapped && code && /^[0-9A-Z]{5}$/.test(code)) mapped = 'QUERY_ERROR';
  mapped ??= 'INTERNAL';
  const extras: Parameters<typeof suiteError>[2] = { retryable: RETRYABLE.has(mapped) };
  if (code && /^[0-9A-Z]{5}$/.test(code)) extras.engineCode = code;
  const detail = text(native.detail);
  if (detail) extras.detail = detail;
  const hint = text(native.hint);
  if (hint) extras.hint = hint;
  return suiteError(mapped, message, extras);
}

/**
 * The server's 1-based character position (code points, as Postgres counts them in UTF-8) → a 0-based UTF-16 offset
 * into `statement`, with a 1-based line and column, the way the editor counts them.
 */
export function errorPosition(
  statement: string,
  position: number,
): { offset: number; line: number; column: number } {
  let offset = 0;
  let line = 1;
  let lineStart = 0;
  let characters = 1;
  for (const char of statement) {
    if (characters >= position) break;
    offset += char.length;
    characters++;
    if (char === '\n') {
      line++;
      lineStart = offset;
    }
  }
  return { offset, line, column: offset - lineStart + 1 };
}

/** Errors from running a statement. `cancelRequested` tells a user cancel (57014) from a statement timeout. */
export function mapPostgresError(
  error: unknown,
  statement: string,
  cancelRequested = false,
): SuiteErrorException {
  if (isSuiteError(error)) return error as SuiteErrorException;
  const native = (typeof error === 'object' && error !== null ? error : {}) as NativeError;
  const code = text(native.code);
  // Connection exceptions (08…) and administrator shutdowns (57P0x) end the session.
  if (code && (code.startsWith('08') || code.startsWith('57P')))
    return suiteError('CONNECTION_LOST', text(native.message) ?? 'The connection was lost.', {
      engineCode: code,
      retryable: true,
    });
  if (!code || !/^[0-9A-Z]{5}$/.test(code)) return mapConnectionError(error);
  const message = text(native.message) ?? 'The statement failed.';
  const extras: Parameters<typeof suiteError>[2] = { engineCode: code };
  const detail = text(native.detail);
  if (detail) extras.detail = detail;
  const hint = text(native.hint);
  if (hint) extras.hint = hint;
  const position = Number(text(native.position));
  if (Number.isInteger(position) && position > 0) extras.position = errorPosition(statement, position);
  if (code === '57014') return suiteError(cancelRequested ? 'CANCELLED' : 'TIMEOUT', message, extras);
  return suiteError(SQLSTATE_CODES[code] ?? 'QUERY_ERROR', message, extras);
}
