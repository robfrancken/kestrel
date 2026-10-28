import {
  isSuiteError,
  suiteError,
  SuiteErrorException,
  toPlainSuiteError,
  type SuiteError,
  type SuiteErrorCode,
} from '@suite/contracts';

// tedious's errors as SuiteErrors (WP 5.3 plan §2.8). tedious gives ConnectionError (login, sockets, TLS) and
// RequestError (the server's errors, cancels) a `code`; server errors also carry SQL Server's number, state, class,
// procedure and line. Several errors from one request arrive as an AggregateError, of which the first decides.

export interface ErrorContext {
  /** The batch as sent, for an error's position; null while connecting. */
  sql: string | null;
  /** Scrubbed from every message, detail and hint as a last layer (the core also masks known secrets). */
  password: string | null;
  /** A transaction was open: a lost connection rolled it back. */
  inTransaction?: boolean;
  /** The session's statement timeout cancelled the batch, not the user. */
  timedOut?: boolean;
}

interface TediousFields {
  code?: string;
  number?: number;
  state?: number;
  class?: number;
  procName?: string;
  lineNumber?: number;
  cause?: unknown;
  /** The server's errors during login, which tedious keeps only the last of (tds-port.ts adds them). */
  serverErrors?: { number: number; message: string }[];
}

const DATABASE_MISSING = new Set([4060, 911]);
const RETRYABLE = new Set([1205, 1222]);
const REFUSED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
const TLS = /^(CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|ERR_TLS_|ERR_SSL_|HOSTNAME_MISMATCH)/;
/** Node's codes for a certificate that failed its check, rather than a failed handshake. */
const CERTIFICATE = /^(CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|ERR_TLS_CERT_|HOSTNAME_MISMATCH)/;
const CERTIFICATE_HINT =
  'The server’s certificate couldn’t be checked. For a self-signed local server, choose TLS mode Require: it ' +
  'encrypts without checking the certificate.';
const REDIRECT_HINT =
  "Azure redirected this connection to another server, which this connection doesn't allow. Set the server's " +
  'connection policy to Proxy, or connect from outside Azure (Proxy is the default there).';
const ENCRYPTION_HINT = 'This server requires encryption. Choose TLS mode require or verify-full.';
const NO_ENCRYPTION_HINT =
  "This server can't encrypt. Mode disable reaches it only on this computer or through an SSH tunnel.";

/** The first error of an AggregateError, or the error itself. */
const first = (error: unknown): unknown =>
  error instanceof AggregateError && error.errors.length > 0 ? error.errors[0] : error;

/** The innermost `cause` with a code: the socket's own error under tedious's ESOCKET. */
function rootCause(error: TediousFields): TediousFields {
  let current: TediousFields = error;
  while (typeof current.cause === 'object' && current.cause !== null) current = current.cause;
  return current;
}

/** The editor position of a server error: its line's start, at the first token the message quotes when the line has it. */
function positionOf(sql: string, line: number | undefined, message: string): SuiteError['position'] {
  if (!line || line < 1) return undefined;
  const lines = sql.split('\n');
  const text = lines[line - 1];
  if (text === undefined) return undefined;
  const start = lines.slice(0, line - 1).reduce((offset, each) => offset + each.length + 1, 0);
  const quoted = /'([^']+)'/.exec(message)?.[1];
  const at = quoted ? text.indexOf(quoted) : -1;
  const column = (at === -1 ? 0 : at) + 1;
  return { offset: start + column - 1, line, column };
}

function scrub(error: SuiteError, password: string | null): SuiteErrorException {
  const clean = (text: string | undefined) =>
    text === undefined || !password ? text : text.split(password).join('[password]');
  const { code, message, ...rest } = error;
  const extras: Partial<SuiteError> = { ...rest };
  for (const key of ['detail', 'hint'] as const) {
    const value = clean(rest[key]);
    if (value === undefined) delete extras[key];
    else extras[key] = value;
  }
  return suiteError(code, clean(message) ?? '', extras);
}

function map(error: unknown, context: ErrorContext): SuiteError {
  const raw = first(error);
  if (isSuiteError(raw)) return toPlainSuiteError(raw);
  const fields = (typeof raw === 'object' && raw !== null ? raw : {}) as TediousFields;
  const message = raw instanceof Error ? raw.message : String(raw);
  const make = (code: SuiteErrorCode, extras: Partial<SuiteError> = {}): SuiteError => ({
    code,
    message,
    retryable: false,
    ...extras,
  });
  const root = rootCause(fields);
  if (isSuiteError(root)) {
    const plain = toPlainSuiteError(root);
    // tedious names the server it was redirected from in its message; any other refusal keeps the gate's own hint.
    return plain.code === 'EGRESS_DENIED' && /\(redirected from /.test(message)
      ? { ...plain, hint: REDIRECT_HINT }
      : plain;
  }
  // A new connection starts at verify-full (review of #452), so a local server's self-signed certificate lands here.
  if (root.code && CERTIFICATE.test(root.code)) return make('TLS_ERROR', { hint: CERTIFICATE_HINT });
  switch (fields.code) {
    case 'ELOGIN': {
      const missing = fields.serverErrors?.find((each) => DATABASE_MISSING.has(each.number));
      return missing ? make('DATABASE_NOT_FOUND', { message: missing.message }) : make('AUTH_FAILED');
    }
    case 'EENCRYPT':
      return make('TLS_ERROR', {
        hint: /requires encryption/i.test(message) ? ENCRYPTION_HINT : NO_ENCRYPTION_HINT,
      });
    case 'ECANCEL':
      return context.timedOut
        ? make('TIMEOUT', { message: 'The batch ran past its timeout' })
        : make('CANCELLED', { message: 'The batch was cancelled' });
    case 'ETIMEOUT':
      return make(context.sql === null ? 'CONNECTION_TIMEOUT' : 'TIMEOUT');
    case 'ESOCKET':
    case 'ECLOSE':
    case 'EINVALIDSTATE':
    case 'ECONNRESET': {
      if (root.code && REFUSED.has(root.code)) return make('CONNECTION_REFUSED');
      if (root.code && TLS.test(root.code)) return make('TLS_ERROR');
      return make(
        'CONNECTION_LOST',
        context.inTransaction ? { detail: 'The open transaction was rolled back.' } : {},
      );
    }
  }
  if (typeof fields.number === 'number') {
    if (DATABASE_MISSING.has(fields.number)) return make('DATABASE_NOT_FOUND');
    if (fields.number === 18456) return make('AUTH_FAILED');
    const detail = [
      fields.state === undefined ? null : `State ${fields.state}`,
      fields.class === undefined ? null : `class ${fields.class}`,
      fields.procName ? `procedure ${fields.procName}` : null,
    ].filter((part) => part !== null);
    const position = context.sql === null ? undefined : positionOf(context.sql, fields.lineNumber, message);
    return make('QUERY_ERROR', {
      engineCode: String(fields.number),
      retryable: RETRYABLE.has(fields.number),
      ...(detail.length > 0 ? { detail: detail.join(', ') } : {}),
      ...(position ? { position } : {}),
    });
  }
  return make(context.sql === null ? 'CONNECTION_REFUSED' : 'QUERY_ERROR');
}

/** A SuiteError for anything tedious, the gate or the server raised, with the password scrubbed out. */
export function sqlserverError(error: unknown, context: ErrorContext): SuiteErrorException {
  if (error instanceof SuiteErrorException && !context.password) return error;
  return scrub(map(error, context), context.password);
}
