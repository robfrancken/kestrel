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

/**
 * The privilege a refused pg_cancel_backend or pg_terminate_backend needs (WP 5.10), from the wording of 14 and 15
 * ("must be a member of … or member of pg_signal_backend", "must be a superuser to terminate superuser process") and
 * of 16 and later (the detail names "pg_signal_backend", or the SUPERUSER attribute). Null for any other refusal.
 */
export function signalPrivilege(message: string, detail: string | undefined): string | null {
  const text = `${message}\n${detail ?? ''}`;
  if (text.includes('pg_signal_backend')) return 'pg_signal_backend';
  if (/superuser/i.test(text) && /\b(cancel|terminat)/i.test(text)) return 'superuser';
  return null;
}

/**
 * The privilege a refused role statement needs (WP 5.11): CREATE, ALTER, DROP or RENAME ROLE and GRANT of a role, in
 * the wording of 14 and 15 ("permission denied to create role", "must be superuser to …", "must have admin option on
 * role …") and of 16 and later, whose detail names the attribute ("Only roles with the CREATEROLE attribute …") or the
 * ADMIN option. Null for any other refusal.
 */
export function rolePrivilege(message: string, detail: string | undefined): string | null {
  const text = `${message}\n${detail ?? ''}`;
  const attribute = /Only roles with the ([A-Z]+) attribute/.exec(text)?.[1];
  if (attribute !== undefined) return attribute === 'SUPERUSER' ? 'superuser' : attribute;
  if (/must be superuser to /i.test(text)) return 'superuser';
  if (/admin option/i.test(text)) return 'ADMIN OPTION';
  if (/permission denied to (create|alter|drop|rename) role/i.test(text)) return 'CREATEROLE';
  return null;
}

/**
 * Errors from running a statement. `cancelRequested` tells a user cancel (57014) from a statement timeout, as does the
 * server's English wording.
 */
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
  // The credcheck extension refuses a password that arrives already hashed, as 28000. That's no failed sign-in, and
  // the driver sends a SCRAM verifier so the password never reaches the server's logs (WP 5.11, review of #227).
  if (code === '28000' && /password type is not a plain text/i.test(message))
    return suiteError(
      'QUERY_ERROR',
      'The server’s credcheck extension refuses passwords that arrive already hashed, and this one is sent as a ' +
        'SCRAM verifier so it never reaches the server’s logs.',
      {
        ...extras,
        hint: 'An administrator can allow verifiers with credcheck.encrypted_password_allowed = on.',
      },
    );
  // A cancel from another session (pg_cancel_backend, WP 5.10) says "user request" too, without our own request.
  if (code === '57014')
    return suiteError(
      cancelRequested || /due to user request/i.test(message) ? 'CANCELLED' : 'TIMEOUT',
      message,
      extras,
    );
  const privilege =
    code === '42501' ? (signalPrivilege(message, detail) ?? rolePrivilege(message, detail)) : null;
  if (privilege !== null) extras.data = { reason: 'missingPrivilege', privilege };
  // A role that still owns objects or holds privileges somewhere can't be dropped (WP 5.11).
  if (code === '2BP01') extras.data = { reason: 'hasDependents' };
  return suiteError(SQLSTATE_CODES[code] ?? 'QUERY_ERROR', message, extras);
}
