import { ftError, isFtError, type FtErrorCode, type FtErrorException } from '@suite/contracts';

// Native errors → FtError (spec 02 §3, WP 1.1 item 6). Messages are the server's or the socket's own text, which
// never contains the password.

/** The fields a server ErrorResponse carries (pg's DatabaseError), or a Node socket error's `code`. */
interface NativeError {
  message?: unknown;
  code?: unknown;
  detail?: unknown;
  hint?: unknown;
  position?: unknown;
}

const SQLSTATE_CODES: Record<string, FtErrorCode> = {
  '28P01': 'AUTH_FAILED',
  '28000': 'AUTH_FAILED',
  '3D000': 'DATABASE_NOT_FOUND',
  '25006': 'READ_ONLY_VIOLATION',
};

const SOCKET_CODES: Record<string, FtErrorCode> = {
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

const RETRYABLE: ReadonlySet<FtErrorCode> = new Set([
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
export function mapConnectionError(error: unknown): FtErrorException {
  if (isFtError(error)) return error as FtErrorException;
  const native = (typeof error === 'object' && error !== null ? error : {}) as NativeError;
  const message = text(native.message) ?? 'The connection to the server failed.';
  const code = text(native.code);
  let mapped: FtErrorCode | undefined = code ? (SQLSTATE_CODES[code] ?? SOCKET_CODES[code]) : undefined;
  if (!mapped && isTlsError(code, message)) mapped = 'TLS_ERROR';
  if (!mapped && /timeout expired|timed out/i.test(message)) mapped = 'CONNECTION_TIMEOUT';
  if (!mapped && /Connection terminated|terminating connection|ended/i.test(message))
    mapped = 'CONNECTION_LOST';
  if (!mapped && code && /^[0-9A-Z]{5}$/.test(code)) mapped = 'QUERY_ERROR';
  mapped ??= 'INTERNAL';
  const extras: Parameters<typeof ftError>[2] = { retryable: RETRYABLE.has(mapped) };
  if (code && /^[0-9A-Z]{5}$/.test(code)) extras.engineCode = code;
  const detail = text(native.detail);
  if (detail) extras.detail = detail;
  const hint = text(native.hint);
  if (hint) extras.hint = hint;
  return ftError(mapped, message, extras);
}

/** Errors from running a statement. `cancelRequested` tells a user cancel (57014) from a statement timeout. */
export function mapPostgresError(
  error: unknown,
  _statement: string,
  cancelRequested = false,
): FtErrorException {
  if (isFtError(error)) return error as FtErrorException;
  const native = (typeof error === 'object' && error !== null ? error : {}) as NativeError;
  const code = text(native.code);
  if (!code || !/^[0-9A-Z]{5}$/.test(code) || code.startsWith('08')) return mapConnectionError(error);
  const message = text(native.message) ?? 'The statement failed.';
  const extras: Parameters<typeof ftError>[2] = { engineCode: code };
  const detail = text(native.detail);
  if (detail) extras.detail = detail;
  const hint = text(native.hint);
  if (hint) extras.hint = hint;
  if (code === '57014') return ftError(cancelRequested ? 'CANCELLED' : 'TIMEOUT', message, extras);
  return ftError(SQLSTATE_CODES[code] ?? 'QUERY_ERROR', message, extras);
}
