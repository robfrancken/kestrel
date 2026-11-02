import { ClickHouseError } from '@clickhouse/client-web';
import { isSuiteError, suiteError, SuiteErrorException, type SuiteErrorCode } from '@suite/contracts';

// ClickHouse errors → SuiteError (WP 5.5 plan §2.3, §2.9, spec 02 §3): the server's numbered exceptions (from an
// error answer, or an `exception` line in a stream), aborts the driver made, network failures and the gate's own
// errors. Messages come from the server or are fixed text, never a request URL or a header; and as a last layer the
// password is replaced wherever it shows up.

export type Stop = 'cancel' | 'timeout';

export interface ErrorContext {
  /** The statement as sent, to place a syntax error in; null when the error can't be placed in the user's text. */
  sql: string | null;
  password: string | null;
  /** While connecting a network failure is CONNECTION_REFUSED; after, CONNECTION_LOST. */
  connecting?: boolean;
  /** The connect may be an SSH tunnel to the server's HTTPS port (endpoint.ts, mayBeTunnelled). */
  tunnelHint?: boolean;
  /** Why the driver aborted the request, when it did. */
  cause?: Stop;
}

const KEPT_WRITES = 'ClickHouse stops a read at once; a write that already changed data keeps what it wrote.';
export const TUNNEL_PORT_HINT = 'Through an SSH tunnel, enter the server’s HTTP port (8123) in Port.';
/** The longest server message kept. */
const MAX_MESSAGE = 16 * 1024;

const SERVER_CODES: Readonly<Record<string, SuiteErrorCode>> = {
  '81': 'DATABASE_NOT_FOUND',
  '159': 'TIMEOUT',
  '164': 'READ_ONLY_VIOLATION',
  '192': 'AUTH_FAILED',
  '193': 'AUTH_FAILED',
  '194': 'AUTH_FAILED',
  '394': 'CANCELLED',
  '516': 'AUTH_FAILED',
};
/** Too many simultaneous queries, too many parts: worth trying again. */
const RETRYABLE = new Set(['202', '252']);

const NETWORK_TIMEOUT = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT']);
/** The connection was reset or closed, or the answer wasn't HTTP: a TLS port that got plain HTTP answers this way. */
const NOT_HTTP = /^(?:ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED|HPE_)/;
const NETWORK =
  /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED|HPE_)/;
const TLS_CODE = /^(?:CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_)/;

const codeOf = (value: unknown): string | null => {
  const code = (value as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
};
const networkCode = (error: unknown): string | null =>
  codeOf((error as { cause?: unknown } | null)?.cause) ?? codeOf(error);
const isAbort = (error: unknown): boolean =>
  (error as { name?: unknown } | null)?.name === 'AbortError' ||
  (error instanceof Error && error.message === 'The user aborted a request.');

/** An error text client-web couldn't parse, because chFetch cut its body before the `(TYPE)` at its end. */
const CUT_ERROR = /^Code: (\d+)\. DB::Exception: /;

const cut = (text: string): string => (text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text);

/** `(line L, col C)` in a syntax error, with C counted in UTF-8 bytes, as an offset into `sql`. */
function positionOf(message: string, sql: string | null) {
  const at = /\(line (\d+), col (\d+)\)/.exec(message);
  if (!at || sql === null) return undefined;
  const line = Number(at[1]);
  const lines = sql.split('\n');
  const text = lines[line - 1];
  if (text === undefined) return undefined;
  let bytes = Number(at[2]) - 1;
  let index = 0;
  for (const char of text) {
    if (bytes <= 0) break;
    bytes -= Buffer.byteLength(char, 'utf8');
    index += char.length;
  }
  const offset = lines.slice(0, line - 1).reduce((sum, previous) => sum + previous.length + 1, 0) + index;
  return { offset, line, column: index + 1 };
}

function fromServer(error: ClickHouseError, sql: string | null): SuiteErrorException {
  const message = cut(error.message.trim());
  const extras = { engineCode: error.code };
  const mapped = SERVER_CODES[error.code];
  if (mapped !== undefined) return suiteError(mapped, message, extras);
  if (RETRYABLE.has(error.code)) return suiteError('QUERY_ERROR', message, { ...extras, retryable: true });
  const position = error.code === '62' ? positionOf(message, sql) : undefined;
  return suiteError('QUERY_ERROR', message, position ? { ...extras, position } : extras);
}

function fromNetwork(error: unknown, ctx: ErrorContext): SuiteErrorException | null {
  const code = networkCode(error);
  if (code !== null && TLS_CODE.test(code))
    return suiteError('TLS_ERROR', 'The ClickHouse server’s certificate wasn’t accepted.', {
      engineCode: code,
    });
  const network = code !== null && (NETWORK.test(code) || NETWORK_TIMEOUT.has(code));
  if (!network && !(error instanceof TypeError)) return null;
  const extras = {
    retryable: true,
    ...(code === null ? {} : { engineCode: code }),
    ...(ctx.connecting === true && ctx.tunnelHint === true && code !== null && NOT_HTTP.test(code)
      ? { hint: TUNNEL_PORT_HINT }
      : {}),
  };
  if (ctx.connecting !== true)
    return suiteError('CONNECTION_LOST', 'The connection to the ClickHouse server was lost.', extras);
  if (code !== null && NETWORK_TIMEOUT.has(code))
    return suiteError('CONNECTION_TIMEOUT', 'The ClickHouse server didn’t answer in time.', extras);
  return suiteError('CONNECTION_REFUSED', 'Couldn’t reach the ClickHouse server.', extras);
}

function mapped(error: unknown, ctx: ErrorContext): SuiteErrorException {
  if (ctx.cause === 'timeout')
    return suiteError('TIMEOUT', `The statement ran longer than the statement timeout. ${KEPT_WRITES}`, {
      retryable: true,
    });
  if (ctx.cause === 'cancel') return suiteError('CANCELLED', `Cancelled. ${KEPT_WRITES}`);
  if (error instanceof SuiteErrorException) return error;
  if (isSuiteError(error)) {
    const { code, message, ...extras } = error;
    return suiteError(code, message, extras);
  }
  if (error instanceof ClickHouseError) return fromServer(error, ctx.sql);
  const cutError = error instanceof Error ? CUT_ERROR.exec(error.message) : null;
  if (cutError !== null && error instanceof Error)
    return fromServer(
      new ClickHouseError({
        code: cutError[1] ?? '',
        type: '',
        message: error.message.slice(cutError[0].length),
      }),
      ctx.sql,
    );
  if (isAbort(error)) return suiteError('CANCELLED', 'The request was cancelled.');
  const network = fromNetwork(error, ctx);
  if (network !== null) return network;
  return suiteError(
    'QUERY_ERROR',
    error instanceof Error && error.message !== '' ? cut(error.message) : 'The ClickHouse request failed.',
  );
}

/** `error` as a SuiteError, with the password replaced wherever it shows up. */
export function clickhouseError(error: unknown, ctx: ErrorContext): SuiteErrorException {
  const result = mapped(error, ctx);
  const { password } = ctx;
  if (password === null || password === '') return result;
  const clean = (text: string | undefined) => text?.split(password).join('[password]');
  if (![result.message, result.detail, result.hint].some((text) => text?.includes(password))) return result;
  const { code, message, detail, hint, ...extras } = result.toJSON();
  return suiteError(code, clean(message) ?? '', {
    ...extras,
    ...(detail === undefined ? {} : { detail: clean(detail) }),
    ...(hint === undefined ? {} : { hint: clean(hint) }),
  });
}
