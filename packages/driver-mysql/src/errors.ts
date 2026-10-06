import { ftError, isFtError, type FtErrorCode, type FtErrorException } from '@suite/contracts';

// Native errors → FtError (spec 02 §3, WP 1.2 item 8). Messages are the server's or the socket's own text, which
// never contains the password.

/** A mysql2 error: a server error carries `errno` and `sqlState`; a socket or protocol error only `code`. */
interface NativeError {
  message?: unknown;
  code?: unknown;
  errno?: unknown;
  sqlState?: unknown;
}

/** Raised by the guarded RSA auth plugins when the server wants its public key and retrieval isn't allowed. */
export class PublicKeyRetrievalRefused extends Error {
  constructor(plugin: string) {
    super(`The server asked to send its RSA public key for ${plugin} over an unencrypted connection.`);
  }
}

const ERRNO_CODES: Record<number, FtErrorCode> = {
  1044: 'AUTH_FAILED', // access denied to the database at login
  1045: 'AUTH_FAILED',
  1049: 'DATABASE_NOT_FOUND',
  1698: 'AUTH_FAILED',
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
  PROTOCOL_CONNECTION_LOST: 'CONNECTION_LOST',
  HANDSHAKE_SSL_ERROR: 'TLS_ERROR',
  HANDSHAKE_NO_SSL_SUPPORT: 'TLS_ERROR',
};

const RETRYABLE: ReadonlySet<FtErrorCode> = new Set([
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
]);

export const PUBLIC_KEY_HINT =
  "Use TLS (TLS mode 'require' or stricter), or turn on Allow public key retrieval in the connection's advanced " +
  'options. Fetching the key over an unencrypted connection lets a man-in-the-middle pose as the server and read ' +
  'the password, so allow it only on networks you trust.';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function isTlsError(code: string | undefined, message: string): boolean {
  if (code && (/^ERR_(TLS|SSL)_/.test(code) || /CERT|SIGNATURE|ISSUER/.test(code))) return true;
  return /certificate|\bTLS\b|\bSSL\b|self[- ]signed|secure connection/i.test(message);
}

const native = (error: unknown): NativeError => (typeof error === 'object' && error !== null ? error : {});

/** The engine extras of a server error: errno as engineCode, SQLSTATE in detail. */
export function serverExtras(error: unknown): Parameters<typeof ftError>[2] {
  const n = native(error);
  const extras: Parameters<typeof ftError>[2] = {};
  if (typeof n.errno === 'number') extras.engineCode = String(n.errno);
  const sqlState = text(n.sqlState);
  if (sqlState) extras.detail = `SQLSTATE ${sqlState}`;
  return extras;
}

/** Errors raised while connecting or by a broken connection. */
export function mapConnectionError(error: unknown): FtErrorException {
  if (isFtError(error)) return error as FtErrorException;
  if (error instanceof PublicKeyRetrievalRefused)
    return ftError('AUTH_FAILED', error.message, { hint: PUBLIC_KEY_HINT });
  const n = native(error);
  const message = text(n.message) ?? 'The connection to the server failed.';
  const code = text(n.code);
  const errno = typeof n.errno === 'number' && text(n.sqlState) ? n.errno : undefined;
  let mapped: FtErrorCode | undefined = errno !== undefined ? ERRNO_CODES[errno] : undefined;
  if (!mapped && code) mapped = SOCKET_CODES[code];
  if (!mapped && isTlsError(code, message)) mapped = 'TLS_ERROR';
  if (!mapped && errno !== undefined) mapped = 'QUERY_ERROR';
  mapped ??= 'INTERNAL';
  return ftError(mapped, message, { ...serverExtras(error), retryable: RETRYABLE.has(mapped) });
}
