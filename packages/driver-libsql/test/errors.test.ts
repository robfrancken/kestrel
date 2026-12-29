import { suiteError } from '@suite/contracts';
import { ClosedError, HttpServerError, ResponseError } from '@libsql/hrana-client';
import { LOCKED_HINT } from '@suite/driver-sqlite/family';
import { describe, expect, it } from 'vitest';

import { libsqlError } from '../src/errors';

// Errors (plan §2.7, Task 5.4): HTTP answers, Hrana errors, fetch failures and aborts as SuiteErrors, the token never
// in one.

const TOKEN = 'tok-3f1c9e';
const ctx = { sql: 'SELEC 1', token: TOKEN };
const hrana = (message: string, code?: string) => new ResponseError(message, { message, code });
const network = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(`connect ${code}`), { code }) });

describe('libsqlError', () => {
  it.each([
    [new HttpServerError('Server returned HTTP status 401: Unauthorized', 401), 'AUTH_FAILED'],
    [new HttpServerError('Server returned HTTP status 404', 404), 'DATABASE_NOT_FOUND'],
    [hrana("Namespace `x` doesn't exist", 'NAMESPACE_DOESNT_EXIST'), 'DATABASE_NOT_FOUND'],
    [new HttpServerError('Server returned HTTP status 502', 502), 'CONNECTION_REFUSED'],
    [network('ECONNREFUSED'), 'CONNECTION_REFUSED'],
    [network('ENOTFOUND'), 'CONNECTION_REFUSED'],
    [network('ETIMEDOUT'), 'CONNECTION_TIMEOUT'],
    [network('UND_ERR_CONNECT_TIMEOUT'), 'CONNECTION_TIMEOUT'],
    [network('CERT_HAS_EXPIRED'), 'TLS_ERROR'],
    [network('ERR_TLS_CERT_ALTNAME_INVALID'), 'TLS_ERROR'],
    [network('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), 'TLS_ERROR'],
    [network('ECONNRESET'), 'CONNECTION_LOST'],
    [hrana('The stream has expired due to inactivity', 'STREAM_EXPIRED'), 'CONNECTION_LOST'],
    [hrana('Response is too large', 'RESPONSE_TOO_LARGE'), 'QUERY_ERROR'],
    [hrana('SQLite error: attempt to write a readonly database', 'SQLITE_READONLY'), 'READ_ONLY_VIOLATION'],
    [hrana('SQLite error: database is locked', 'SQLITE_BUSY'), 'QUERY_ERROR'],
    [hrana('SQLite error: no such table: nope', 'SQLITE_ERROR'), 'QUERY_ERROR'],
  ] as const)('maps %s to %s', (error, code) => {
    expect(libsqlError(error, ctx)).toMatchObject({ code });
  });

  it('maps a 403 to READ_ONLY_VIOLATION on a write only: connecting and reads get AUTH_FAILED', () => {
    // libsql-server 0.24 answers a write under a read-only token with HTTP 403 ("Authorization forbidden"), a bad
    // token with 401. A 403 on a read, connecting included, means the token doesn't reach this database at all.
    const forbidden = new HttpServerError('Server returned HTTP status 403', 403);
    for (const sql of [
      null,
      'SELECT sqlite_version()',
      "SELECT name FROM sqlite_schema WHERE type = 'table'",
    ])
      expect(libsqlError(forbidden, { sql, token: TOKEN }), String(sql)).toMatchObject({
        code: 'AUTH_FAILED',
      });
    for (const sql of ['INSERT INTO t VALUES (1)', 'CREATE TABLE t (a INTEGER)', 'PRAGMA user_version = 5']) {
      const write = libsqlError(forbidden, { sql, token: TOKEN });
      expect(write.code, sql).toBe('READ_ONLY_VIOLATION');
      expect(write.hint, sql).toMatch(/read-only token/);
    }
  });

  it('says what to do about a result too large for the server', () => {
    expect(libsqlError(hrana('Response is too large', 'RESPONSE_TOO_LARGE'), ctx).hint).toMatch(/LIMIT/);
  });

  // Hunt 8 F10: a query tab's open transaction holds the lock as surely as another program; SQLite's hint says so.
  it.each(['SQLITE_BUSY', 'SQLITE_LOCKED'])('marks %s retryable, with SQLite’s locked hint', (code) => {
    expect(libsqlError(hrana('SQLite error: database is locked', code), ctx)).toMatchObject({
      code: 'QUERY_ERROR',
      retryable: true,
      hint: LOCKED_HINT,
    });
    expect(LOCKED_HINT).toMatch(/query tab with an open transaction/);
  });

  it('places a syntax error, from SQLite’s message or from the server’s own parser', () => {
    expect(libsqlError(hrana('SQLite error: near "SELEC": syntax error', 'SQLITE_ERROR'), ctx)).toMatchObject(
      {
        message: 'near "SELEC": syntax error',
        engineCode: 'SQLITE_ERROR',
        position: { offset: 0, line: 1, column: 1 },
      },
    );
    const parsed = libsqlError(
      hrana('SQL string could not be parsed: near SELEC, "None": syntax error at (1, 6)', 'SQL_PARSE_ERROR'),
      { sql: 'SELECT 1,\n SELEC', token: null },
    );
    expect(parsed).toMatchObject({ code: 'QUERY_ERROR', position: { line: 1, column: 6 } });
  });

  it('turns an abort into CANCELLED, or TIMEOUT for the statement timeout, saying the server may finish', () => {
    const abort = new DOMException('This operation was aborted', 'AbortError');
    const cancelled = libsqlError(abort, { ...ctx, cause: 'cancel' });
    expect(cancelled).toMatchObject({ code: 'CANCELLED' });
    expect(cancelled.message).toMatch(/server may still finish/);
    expect(libsqlError(abort, { ...ctx, cause: 'timeout' })).toMatchObject({ code: 'TIMEOUT' });
  });

  it('looks through a closed stream to its cause', () => {
    expect(libsqlError(new ClosedError('Stream is closed', network('ECONNREFUSED')), ctx)).toMatchObject({
      code: 'CONNECTION_REFUSED',
    });
  });

  it('keeps a SuiteError, and never carries the token', () => {
    expect(libsqlError(suiteError('EGRESS_DENIED', 'blocked'), ctx)).toMatchObject({ code: 'EGRESS_DENIED' });
    for (const error of [
      hrana(`SQLite error: no such table: ${TOKEN}`, 'SQLITE_ERROR'),
      new HttpServerError(`Server returned HTTP status 401: bad token ${TOKEN}`, 401),
      suiteError('QUERY_ERROR', `x ${TOKEN}`, { detail: TOKEN, hint: TOKEN }),
    ]) {
      const mapped = libsqlError(error, ctx);
      expect(JSON.stringify(mapped) + mapped.message).not.toContain(TOKEN);
    }
  });
});
