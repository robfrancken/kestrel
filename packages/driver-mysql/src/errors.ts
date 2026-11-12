import {
  suiteError,
  isSuiteError,
  type SuiteError,
  type SuiteErrorCode,
  type SuiteErrorException,
} from '@suite/contracts';

import type { Flavor } from './flavor';

// Native errors → SuiteError (spec 02 §3, WP 1.2 item 8). Messages are the server's or the socket's own text, which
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

const ERRNO_CODES: Record<number, SuiteErrorCode> = {
  1044: 'AUTH_FAILED', // access denied to the database at login
  1045: 'AUTH_FAILED',
  1049: 'DATABASE_NOT_FOUND',
  1317: 'CANCELLED', // ER_QUERY_INTERRUPTED: KILL QUERY
  1698: 'AUTH_FAILED',
  1792: 'READ_ONLY_VIOLATION', // ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION
  1969: 'TIMEOUT', // MariaDB ER_STATEMENT_TIMEOUT (max_statement_time)
  3024: 'TIMEOUT', // MySQL ER_QUERY_TIMEOUT (max_execution_time)
};
const SYNTAX_ERROR = 1064;
/** ER_NO_SUCH_THREAD: KILL of a thread that has ended (WP 5.10). */
const UNKNOWN_THREAD = 1094;
/** ER_KILL_DENIED_ERROR: "You are not owner of thread …", killing another account's thread. */
const KILL_DENIED = 1095;
/** ER_SPECIFIC_ACCESS_DENIED_ERROR: "… you need (at least one of) the X or Y privilege(s) …". */
const PRIVILEGE_DENIED = 1227;
/** ER_UNSUPPORTED_PS: the statement can't run as a prepared statement. */
const UNSUPPORTED_PREPARED = 1295;
/** ER_CANNOT_USER_REFERENCED_AS_DEFINER: a view, routine, trigger or event names the account as its definer. */
const DEFINER_DEPENDENTS = 4006;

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
  PROTOCOL_CONNECTION_LOST: 'CONNECTION_LOST',
  HANDSHAKE_SSL_ERROR: 'TLS_ERROR',
  HANDSHAKE_NO_SSL_SUPPORT: 'TLS_ERROR',
};

const RETRYABLE: ReadonlySet<SuiteErrorCode> = new Set([
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
]);

/** WP 5.13: the driver never falls back to writing the values into the SQL; the user does it knowingly. */
export const PREPARED_UNSUPPORTED_HINT =
  "MySQL can't take parameters in this statement. Type the value into the SQL instead.";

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
export function serverExtras(error: unknown): Partial<Omit<SuiteError, 'code' | 'message'>> {
  const n = native(error);
  const extras: Partial<Omit<SuiteError, 'code' | 'message'>> = {};
  if (typeof n.errno === 'number') extras.engineCode = String(n.errno);
  const sqlState = text(n.sqlState);
  if (sqlState) extras.detail = `SQLSTATE ${sqlState}`;
  return extras;
}

/** Errors raised while connecting or by a broken connection. */
export function mapConnectionError(error: unknown): SuiteErrorException {
  if (isSuiteError(error)) return error as SuiteErrorException;
  if (error instanceof PublicKeyRetrievalRefused)
    return suiteError('AUTH_FAILED', error.message, { hint: PUBLIC_KEY_HINT });
  const n = native(error);
  const message = text(n.message) ?? 'The connection to the server failed.';
  const code = text(n.code);
  const errno = typeof n.errno === 'number' && text(n.sqlState) ? n.errno : undefined;
  let mapped: SuiteErrorCode | undefined = errno !== undefined ? ERRNO_CODES[errno] : undefined;
  if (!mapped && code) mapped = SOCKET_CODES[code];
  if (!mapped && isTlsError(code, message)) mapped = 'TLS_ERROR';
  if (!mapped && errno !== undefined) mapped = 'QUERY_ERROR';
  mapped ??= 'INTERNAL';
  return suiteError(mapped, message, { ...serverExtras(error), retryable: RETRYABLE.has(mapped) });
}

export type SyntaxPosition = { offset: number; line: number; column: number } | { line: number };

/** Where each line starts, in UTF-16 offsets. A line ends at \n (so \r\n works too). */
function lineStarts(sql: string): number[] {
  const starts = [0];
  for (let i = 0; i < sql.length; i++) if (sql[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], offset: number): number {
  let line = 1;
  while (line < starts.length && (starts[line] ?? Infinity) <= offset) line++;
  return line;
}

/**
 * The position of a 1064 syntax error, from "… near '<snippet>' at line N". The server quotes up to 80 characters
 * from where parsing failed; MySQL names the line where the snippet starts, MariaDB the line where the lexer
 * stopped, so the occurrence whose span covers line N wins, then the first one. An empty snippet means the
 * statement ended too early. When the snippet isn't in the statement, only the line is known.
 */
export function syntaxErrorPosition(sql: string, message: string): SyntaxPosition | null {
  const match = /near '([\s\S]*)' at line (\d+)\s*$/.exec(message);
  if (!match) return null;
  const snippet = match[1] ?? '';
  const line = Number(match[2]);
  const starts = lineStarts(sql);
  const at = (offset: number) => {
    const l = lineOf(starts, offset);
    return { offset, line: l, column: offset - (starts[l - 1] ?? 0) + 1 };
  };
  if (snippet === '') return at(sql.replace(/[\s;]+$/, '').length);
  const found: number[] = [];
  for (let i = sql.indexOf(snippet); i !== -1; i = sql.indexOf(snippet, i + 1)) found.push(i);
  if (found.length === 0) return { line };
  const covering = found.find((offset) => {
    const first = lineOf(starts, offset);
    const last = lineOf(starts, offset + snippet.length - 1);
    return first <= line && line <= last;
  });
  return at(covering ?? found[0] ?? 0);
}

/** ER_DBACCESS_DENIED_ERROR: a statement on a database the account has no privilege on (AUTH_FAILED at login only). */
const DATABASE_DENIED = 1044;
/** ER_NOT_VALID_PASSWORD: the server's password policy (validate_password, simple_password_check) refused it. */
const PASSWORD_POLICY = 1819;
export const PASSWORD_POLICY_HINT =
  "The server's password policy refused this password: choose a longer one that mixes letters, digits and symbols.";

/**
 * The privilege a refusal names, as the server names it:
 * - 1095, killing another account's thread (WP 5.10): CONNECTION_ADMIN, in each flavour's name for it;
 * - 1227 "you need (at least one of) the CREATE USER privilege(s)": of several, the first that isn't SUPER, which both
 *   engines deprecate;
 * - 1142 "SELECT command denied to user …", 1044 "Access denied for user … to database 'shop'", and 1410, creating an
 *   account with GRANT (WP 5.11).
 */
export function missingPrivilege(errno: number, message: string, flavor: Flavor): string | null {
  if (errno === KILL_DENIED) return flavor === 'mariadb' ? 'CONNECTION ADMIN' : 'CONNECTION_ADMIN';
  if (errno === PRIVILEGE_DENIED) {
    const named = /the (.+?) privilege\(s\)/.exec(message)?.[1];
    if (!named) return null;
    const privileges = named.split(/\s*,\s*|\s+or\s+/).filter((name) => name !== '');
    return privileges.find((name) => name !== 'SUPER') ?? privileges[0] ?? null;
  }
  if (errno === DATABASE_DENIED) {
    const database = /to database '(.*)'/.exec(message)?.[1];
    return database === undefined ? 'access to the database' : `access to database ${database}`;
  }
  if (errno === 1142) return /^([A-Z][A-Z ]*?) command denied/.exec(message)?.[1] ?? null;
  if (errno === 1410) return 'CREATE USER';
  return null;
}

/**
 * Errors from running `statement`; `prepared` when it ran as a prepared statement with bound values (WP 5.13). The
 * flavour names the privilege a refused kill needs.
 */
export function mapQueryError(
  error: unknown,
  statement: string,
  prepared = false,
  flavor: Flavor = 'mysql',
): SuiteErrorException {
  if (isSuiteError(error)) return error as SuiteErrorException;
  const n = native(error);
  const errno = typeof n.errno === 'number' && text(n.sqlState) ? n.errno : undefined;
  if (errno === undefined) return mapConnectionError(error);
  const message = text(n.message) ?? 'The statement failed.';
  const extras = serverExtras(error);
  if (errno === SYNTAX_ERROR) {
    const position = syntaxErrorPosition(statement, message);
    if (position && 'offset' in position) extras.position = position;
    else if (position) extras.data = { line: position.line };
  }
  if (prepared && errno === UNSUPPORTED_PREPARED) extras.hint = PREPARED_UNSUPPORTED_HINT;
  if (errno === UNKNOWN_THREAD)
    return suiteError('NOT_FOUND', message, { ...extras, data: { reason: 'processGone' } });
  const privilege = missingPrivilege(errno, message, flavor);
  if (privilege !== null) extras.data = { reason: 'missingPrivilege', privilege };
  if (errno === DEFINER_DEPENDENTS) extras.data = { reason: 'hasDependents' };
  if (errno === PASSWORD_POLICY) extras.hint = PASSWORD_POLICY_HINT;
  return suiteError(
    errno === DATABASE_DENIED ? 'QUERY_ERROR' : (ERRNO_CODES[errno] ?? 'QUERY_ERROR'),
    message,
    extras,
  );
}
