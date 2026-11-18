import { ClosedError, HttpServerError, ResponseError } from '@libsql/hrana-client';
import { isSuiteError, suiteError, SuiteErrorException, type SuiteErrorCode } from '@suite/contracts';
import { positionOf } from '@suite/driver-sqlite/family';

import { onlyReads } from './reads';

// libSQL errors → SuiteError (WP 5.7 plan §2.7): HTTP answers, Hrana errors, fetch failures and aborts. Messages come
// from the server or are fixed text, never a request; and as a last layer the token is replaced wherever it shows up.

export interface ErrorContext {
  /** The statement that failed, to place a syntax error in. */
  sql: string | null;
  token: string | null;
  /** Why the request was aborted, when the session aborted it. */
  cause?: 'cancel' | 'timeout';
}

const MAY_FINISH =
  'The server may still finish the statement; an open transaction ends when the server drops the session.';
const LOCKED_HINT = 'database is locked by another process';

const NETWORK: Readonly<Record<string, SuiteErrorCode>> = {
  ECONNREFUSED: 'CONNECTION_REFUSED',
  ENOTFOUND: 'CONNECTION_REFUSED',
  EAI_AGAIN: 'CONNECTION_REFUSED',
  EHOSTUNREACH: 'CONNECTION_REFUSED',
  ENETUNREACH: 'CONNECTION_REFUSED',
  ETIMEDOUT: 'CONNECTION_TIMEOUT',
  UND_ERR_CONNECT_TIMEOUT: 'CONNECTION_TIMEOUT',
  UND_ERR_HEADERS_TIMEOUT: 'CONNECTION_TIMEOUT',
  ECONNRESET: 'CONNECTION_LOST',
  EPIPE: 'CONNECTION_LOST',
  UND_ERR_SOCKET: 'CONNECTION_LOST',
};
const TLS_CODE = /^(?:CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_)/;

const codeOf = (value: unknown): string | null => {
  const code = (value as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
};
const isAbort = (value: unknown): boolean => (value as { name?: unknown } | null)?.name === 'AbortError';

/** Where the server's own parser says a syntax error is: `… at (<line>, <column>)`. */
function parserPosition(message: string, sql: string | null) {
  const at = /\bat \((\d+), (\d+)\)\s*$/.exec(message);
  if (!at || sql === null) return undefined;
  const line = Number(at[1]);
  const column = Number(at[2]);
  const lines = sql.split('\n');
  if (line < 1 || line > lines.length) return undefined;
  const offset = lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0) + column - 1;
  return { offset, line, column };
}

function fromServer(message: string, code: string | undefined, sql: string | null): SuiteErrorException {
  const text = message.replace(/^SQLite error: /, '');
  const extras = code === undefined ? {} : { engineCode: code };
  if (code === 'NAMESPACE_DOESNT_EXIST' || /^Namespace .* doesn't exist/.test(text))
    return suiteError('DATABASE_NOT_FOUND', text, extras);
  if (code === 'STREAM_EXPIRED' || code?.startsWith('BATON_'))
    return suiteError('CONNECTION_LOST', 'The libSQL server ended this session.', extras);
  if (code === 'RESPONSE_TOO_LARGE' || /Response is too large/i.test(text))
    return suiteError('QUERY_ERROR', 'The result is larger than the libSQL server returns at once.', {
      ...extras,
      hint: 'A libSQL server returns at most 10 MB per statement unless it is configured otherwise. Add a LIMIT, or browse the table, which pages.',
    });
  if (code?.startsWith('SQLITE_READONLY') || /\breadonly\b|read-only/i.test(text))
    return suiteError('READ_ONLY_VIOLATION', text, extras);
  if (code?.startsWith('SQLITE_BUSY') || code?.startsWith('SQLITE_LOCKED'))
    return suiteError('QUERY_ERROR', text, { ...extras, hint: LOCKED_HINT, retryable: true });
  const position = (sql === null ? undefined : positionOf(text, sql)) ?? parserPosition(text, sql);
  return suiteError('QUERY_ERROR', text, position ? { ...extras, position } : extras);
}

function mapped(error: unknown, ctx: ErrorContext): SuiteErrorException {
  if (ctx.cause === 'timeout')
    return suiteError('TIMEOUT', `The statement ran longer than the statement timeout. ${MAY_FINISH}`, {
      retryable: true,
    });
  if (ctx.cause === 'cancel' || isAbort(error))
    return suiteError('CANCELLED', `Cancelled here. ${MAY_FINISH}`);
  if (error instanceof SuiteErrorException) return error;
  if (isSuiteError(error)) {
    const { code, message, ...extras } = error;
    return suiteError(code, message, extras);
  }
  if (error instanceof ClosedError)
    return error.cause === undefined
      ? suiteError('CONNECTION_LOST', 'The libSQL server closed this session.')
      : mapped(error.cause, ctx);
  if (error instanceof HttpServerError) {
    // A token the server accepts but that may not write gets 403 on a write. On anything else, connecting and reads
    // included, a 403 means the token doesn't reach this database: that's AUTH_FAILED.
    if (error.status === 403 && ctx.sql !== null && !onlyReads(ctx.sql))
      return suiteError('READ_ONLY_VIOLATION', 'The auth token doesn’t allow this statement.', {
        hint: 'A read-only token can only read. To change data, use a token that can write.',
      });
    if (error.status === 401 || error.status === 403)
      return suiteError('AUTH_FAILED', 'The libSQL server refused the auth token.', {
        hint: 'Check the token, or create a new one (turso db tokens create).',
      });
    if (error.status === 404)
      return suiteError('DATABASE_NOT_FOUND', 'The libSQL server has no such database.');
    return suiteError('CONNECTION_REFUSED', `The libSQL server answered HTTP ${error.status}.`, {
      retryable: true,
    });
  }
  if (error instanceof ResponseError) return fromServer(error.message, error.code, ctx.sql);
  const network = codeOf((error as { cause?: unknown } | null)?.cause) ?? codeOf(error);
  if (network !== null && TLS_CODE.test(network))
    return suiteError('TLS_ERROR', 'The libSQL server’s certificate wasn’t accepted.', {
      engineCode: network,
    });
  if (network !== null && NETWORK[network] !== undefined)
    return suiteError(NETWORK[network], 'Couldn’t reach the libSQL server.', {
      engineCode: network,
      retryable: true,
    });
  if (error instanceof TypeError)
    return suiteError('CONNECTION_REFUSED', 'Couldn’t reach the libSQL server.');
  return suiteError('QUERY_ERROR', error instanceof Error ? error.message : 'The libSQL request failed');
}

/** `error` as a SuiteError, with the token replaced wherever it shows up. */
export function libsqlError(error: unknown, ctx: ErrorContext): SuiteErrorException {
  const result = mapped(error, ctx);
  const token = ctx.token;
  if (token === null || token === '') return result;
  const clean = (text: string | undefined) => text?.replaceAll(token, '[token]');
  if (![result.message, result.detail, result.hint].some((text) => text?.includes(token))) return result;
  const { code, message, detail, hint, ...extras } = result.toJSON();
  return suiteError(code, clean(message) ?? '', {
    ...extras,
    ...(detail === undefined ? {} : { detail: clean(detail) }),
    ...(hint === undefined ? {} : { hint: clean(hint) }),
  });
}
