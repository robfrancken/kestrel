import { isSuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  mapConnectionError,
  mapQueryError,
  PASSWORD_POLICY_HINT,
  PREPARED_UNSUPPORTED_HINT,
  syntaxErrorPosition,
} from '../src/errors';

// WP 1.2 item 8: the error table, and positions for syntax errors (1064). The messages below are the servers' own
// text, captured from the Docker servers (MySQL 8.0/8.4/9, MariaDB 10.11/11.8).

const server = (errno: number, sqlState: string, message: string) =>
  Object.assign(new Error(message), { errno, sqlState, code: 'ER_X' });
const socket = (code: string, message = code) => Object.assign(new Error(message), { code });

const syntax = (near: string, line: number, engine = 'MySQL') =>
  server(
    1064,
    '42000',
    `You have an error in your SQL syntax; check the manual that corresponds to your ${engine} server version ` +
      `for the right syntax to use near '${near}' at line ${line}`,
  );

describe('mapQueryError: the error table', () => {
  it.each([
    [1045, '28000', 'AUTH_FAILED'],
    [1049, '42000', 'DATABASE_NOT_FOUND'],
    [1317, '70100', 'CANCELLED'],
    [3024, 'HY000', 'TIMEOUT'],
    [1969, '70100', 'TIMEOUT'],
    [1792, '25006', 'READ_ONLY_VIOLATION'],
    [1146, '42S02', 'QUERY_ERROR'],
    [1062, '23000', 'QUERY_ERROR'],
  ])('maps %i to %s, with the error number and SQLSTATE', (errno, sqlState, code) => {
    const error = mapQueryError(server(errno, sqlState, 'the server says no'), 'SELECT 1');
    expect(isSuiteError(error)).toBe(true);
    expect(error).toMatchObject({
      code,
      message: 'the server says no',
      engineCode: String(errno),
      detail: `SQLSTATE ${sqlState}`,
      retryable: false,
    });
  });

  it.each([
    ['ECONNREFUSED', 'CONNECTION_REFUSED', true],
    ['ETIMEDOUT', 'CONNECTION_TIMEOUT', true],
    ['PROTOCOL_CONNECTION_LOST', 'CONNECTION_LOST', true],
    ['ECONNRESET', 'CONNECTION_LOST', true],
    ['HANDSHAKE_SSL_ERROR', 'TLS_ERROR', false],
  ])('maps the socket error %s to %s', (native, code, retryable) => {
    expect(mapQueryError(socket(native), 'SELECT 1')).toMatchObject({ code, retryable });
  });

  it('passes a SuiteError through unchanged', () => {
    const original = mapQueryError(server(1317, '70100', 'interrupted'), 'SELECT 1');
    expect(mapQueryError(original, 'SELECT 1')).toBe(original);
  });

  it('maps the same errno table at connect', () => {
    expect(mapConnectionError(server(1045, '28000', 'Access denied'))).toMatchObject({ code: 'AUTH_FAILED' });
    expect(mapConnectionError(server(1049, '42000', "Unknown database 'x'"))).toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });
});

describe('mapQueryError: a prepared statement (WP 5.13)', () => {
  const unsupported = server(
    1295,
    'HY000',
    'This command is not supported in the prepared statement protocol yet',
  );

  it('gives errno 1295 a hint to type the value into the SQL', () => {
    const error = mapQueryError(unsupported, 'LOCK TABLES t READ', true);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: '1295', hint: PREPARED_UNSUPPORTED_HINT });
    expect(PREPARED_UNSUPPORTED_HINT).toBe(
      "MySQL can't take parameters in this statement. Type the value into the SQL instead.",
    );
  });

  it('leaves 1295 without the hint when no value was bound', () => {
    expect(mapQueryError(unsupported, "PREPARE s FROM 'LOCK TABLES t READ'").hint).toBeUndefined();
  });
});

describe('mapQueryError: syntax errors', () => {
  it('gives a QUERY_ERROR with the position of the quoted snippet', () => {
    const error = mapQueryError(syntax('SELEC 1', 1), 'SELEC 1');
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1064',
      position: { offset: 0, line: 1, column: 1 },
    });
  });

  it('finds a snippet that starts mid-line', () => {
    const error = mapQueryError(syntax('FORM t', 1), 'SELECT a FORM t');
    expect(error.position).toEqual({ offset: 9, line: 1, column: 10 });
  });

  it('gives no column when the snippet is not in the statement, only the line', () => {
    const error = mapQueryError(syntax('something else', 2), 'SELECT 1,\n 2 FROMM t');
    expect(error.position).toBeUndefined();
    expect(error.data).toEqual({ line: 2 });
  });
});

describe('syntaxErrorPosition', () => {
  const sql = 'SELECT 1,\n  2 FROMM t\n WHERE';

  it("uses the snippet's own line: MySQL reports where it starts, MariaDB where the lexer stopped", () => {
    const expected = { offset: sql.indexOf('t\n WHERE'), line: 2, column: 11 };
    expect(syntaxErrorPosition(sql, "near 't\n WHERE' at line 2")).toEqual(expected);
    expect(syntaxErrorPosition(sql, "near 't\n WHERE' at line 3")).toEqual(expected);
  });

  it('picks the first occurrence on the reported line when the snippet repeats', () => {
    const repeated = 'SELECT x\nFROM t\nWHERE x x';
    expect(syntaxErrorPosition(repeated, "near 'x' at line 3")).toEqual({ offset: 22, line: 3, column: 7 });
  });

  it('falls back to the first occurrence when none is on the reported line', () => {
    expect(syntaxErrorPosition('SELECT 1 1', "near '1' at line 4")).toEqual({
      offset: 7,
      line: 1,
      column: 8,
    });
  });

  it("puts an empty snippet (near '') at the end of the statement", () => {
    expect(syntaxErrorPosition('SELECT 1 +  ;\n', "near '' at line 1")).toEqual({
      offset: 10,
      line: 1,
      column: 11,
    });
  });

  it('matches a snippet the server cut short', () => {
    const long = `SELECT 1 FORM ${'x'.repeat(200)}`;
    const cut = long.slice(9, 9 + 80);
    expect(syntaxErrorPosition(long, `near '${cut}' at line 1`)).toEqual({ offset: 9, line: 1, column: 10 });
  });

  it('keeps quotes inside the snippet', () => {
    const quoted = "SELECT 'a' 'b' FROM";
    expect(syntaxErrorPosition(quoted, "near 'FROM' at line 1")).toMatchObject({ offset: 15 });
    expect(syntaxErrorPosition(quoted, "near ''b' FROM' at line 1")).toMatchObject({ offset: 11 });
  });

  it('counts columns in UTF-16 code units after a CRLF line break', () => {
    expect(syntaxErrorPosition('SELECT 1,\r\n é FROMM', "near 'FROMM' at line 2")).toEqual({
      offset: 14,
      line: 2,
      column: 4,
    });
  });

  it('returns a line-only answer when the snippet cannot be found', () => {
    expect(syntaxErrorPosition('SELECT 1', "near 'zzz' at line 1")).toEqual({ line: 1 });
  });

  it('returns null for a message without a snippet', () => {
    expect(syntaxErrorPosition('SELECT 1', 'Unknown column')).toBeNull();
  });
});

describe('mapQueryError: server activity (WP 5.10)', () => {
  const notOwner = server(1095, 'HY000', 'You are not owner of thread 4101');

  it('names CONNECTION_ADMIN when MySQL refuses to kill another account thread', () => {
    expect(mapQueryError(notOwner, 'KILL CONNECTION 4101', false, 'mysql')).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1095',
      data: { reason: 'missingPrivilege', privilege: 'CONNECTION_ADMIN' },
    });
  });

  it('names CONNECTION ADMIN when MariaDB refuses', () => {
    expect(mapQueryError(notOwner, 'KILL CONNECTION 4101', false, 'mariadb')).toMatchObject({
      data: { reason: 'missingPrivilege', privilege: 'CONNECTION ADMIN' },
    });
  });

  it.each([
    [
      'Access denied; you need (at least one of) the SUPER or CONNECTION_ADMIN privilege(s) for this operation',
      'CONNECTION_ADMIN',
    ],
    [
      'Access denied; you need (at least one of) the SYSTEM_USER privilege(s) for this operation',
      'SYSTEM_USER',
    ],
    [
      'Access denied; you need (at least one of) the CONNECTION ADMIN privilege(s) for this operation',
      'CONNECTION ADMIN',
    ],
    ['Access denied; you need (at least one of) the SUPER privilege(s) for this operation', 'SUPER'],
  ])('names the privilege a 1227 asks for: %s', (message, privilege) => {
    expect(mapQueryError(server(1227, '42000', message), 'KILL 1')).toMatchObject({
      code: 'QUERY_ERROR',
      data: { reason: 'missingPrivilege', privilege },
    });
  });

  it('keeps a 1227 that names no privilege without a reason', () => {
    expect(mapQueryError(server(1227, '42000', 'Access denied'), 'KILL 1').data).toBeUndefined();
  });

  it('reports an unknown thread as a session that has ended', () => {
    expect(mapQueryError(server(1094, 'HY000', 'Unknown thread id: 4101'), 'KILL QUERY 4101')).toMatchObject({
      code: 'NOT_FOUND',
      engineCode: '1094',
      data: { reason: 'processGone' },
    });
  });
});

// WP 5.11 (plan §2.2): an account statement the user lacks the privilege for names it, and a drop that a definer
// stops says so.
describe('mapQueryError: privileges and dependents', () => {
  it.each([
    [
      1227,
      '42000',
      'Access denied; you need (at least one of) the CREATE USER privilege(s) for this operation',
      'CREATE USER',
    ],
    [
      1227,
      '42000',
      'Access denied; you need (at least one of) the SYSTEM_USER privilege(s) for this operation',
      'SYSTEM_USER',
    ],
    [1410, '42000', 'You are not allowed to create a user with GRANT', 'CREATE USER'],
    [1142, '42000', "SELECT command denied to user 'shop_app'@'%' for table 'user'", 'SELECT'],
  ])('%i names the missing privilege', (errno, sqlState, message, privilege) => {
    expect(mapQueryError(server(errno, sqlState, message), 'CREATE USER x')).toMatchObject({
      code: 'QUERY_ERROR',
      message,
      data: { reason: 'missingPrivilege', privilege },
    });
  });

  it('1044 on a statement is a missing privilege, not a failed sign-in', () => {
    const message = "Access denied for user 'shop_app'@'%' to database 'mysql'";
    expect(mapQueryError(server(1044, '42000', message), 'SELECT 1 FROM mysql.user')).toMatchObject({
      code: 'QUERY_ERROR',
      data: { reason: 'missingPrivilege', privilege: 'access to database mysql' },
    });
    expect(mapConnectionError(server(1044, '42000', message)).code).toBe('AUTH_FAILED');
  });

  it('1819 says the password policy refused the password', () => {
    const message = 'Your password does not satisfy the current policy requirements';
    expect(mapQueryError(server(1819, 'HY000', message), 'ALTER USER x')).toMatchObject({
      code: 'QUERY_ERROR',
      message,
      hint: PASSWORD_POLICY_HINT,
    });
  });

  it('a 1227 whose message names no privilege carries none', () => {
    expect(mapQueryError(server(1227, '42000', 'Access denied'), 'X').data).toBeUndefined();
  });

  it('4006 has dependents', () => {
    const message = "User 'x'@'%' is referenced as a definer account in a stored routine.";
    expect(mapQueryError(server(4006, 'HY000', message), 'DROP USER x')).toMatchObject({
      code: 'QUERY_ERROR',
      message,
      data: { reason: 'hasDependents' },
    });
  });

  it('1396 keeps its message', () => {
    const message = "Operation DROP USER failed for 'x'@'%'";
    expect(mapQueryError(server(1396, 'HY000', message), 'DROP USER x')).toMatchObject({
      code: 'QUERY_ERROR',
      message,
    });
  });
});
