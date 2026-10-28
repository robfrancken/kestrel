import { suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { sqlserverError } from '../src/errors';
import { PASSWORD, serverError, tediousError } from './support';

// WP 5.3 plan §2.8: tedious's errors as SuiteErrors, the password never in one.

const map = (error: unknown, sql: string | null = null) => sqlserverError(error, { sql, password: PASSWORD });
const wrapped = (code: string, cause: unknown) =>
  Object.assign(
    new Error(`Failed to connect to db.example.test:1433 - ${String((cause as Error).message)}`),
    {
      code,
      cause,
    },
  );

describe('sqlserverError', () => {
  it('maps login failures and missing databases', () => {
    expect(map(tediousError("Login failed for user 'suite'.", 'ELOGIN'))).toMatchObject({
      code: 'AUTH_FAILED',
      message: "Login failed for user 'suite'.",
    });
    const missing = tediousError("Login failed for user 'suite'.", 'ELOGIN', {
      serverErrors: [
        { number: 4060, message: 'Cannot open database "nope" requested by the login. The login failed.' },
        { number: 18456, message: "Login failed for user 'suite'." },
      ],
    });
    expect(map(missing)).toMatchObject({
      code: 'DATABASE_NOT_FOUND',
      message: 'Cannot open database "nope" requested by the login. The login failed.',
    });
    expect(map(serverError(911, "Database 'nope' does not exist."))).toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
    expect(map(serverError(18456, "Login failed for user 'suite'."))).toMatchObject({ code: 'AUTH_FAILED' });
  });

  it('maps socket failures', () => {
    for (const errno of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])
      expect(map(wrapped('ESOCKET', Object.assign(new Error('x'), { code: errno })))).toMatchObject({
        code: 'CONNECTION_REFUSED',
      });
    expect(map(tediousError('Failed to connect in 15000ms', 'ETIMEOUT'))).toMatchObject({
      code: 'CONNECTION_TIMEOUT',
    });
    for (const error of [
      wrapped('ESOCKET', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })),
      tediousError('Connection closed before request completed.', 'ECLOSE'),
      tediousError('Requests can only be made in the LoggedIn state', 'EINVALIDSTATE'),
    ])
      expect(map(error), error.message).toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('says a lost transaction was rolled back', () => {
    const lost = sqlserverError(tediousError('Connection closed before request completed.', 'ECLOSE'), {
      sql: null,
      password: null,
      inTransaction: true,
    });
    expect(lost.detail).toBe('The open transaction was rolled back.');
  });

  it('maps TLS failures, with a hint for a server that requires encryption', () => {
    expect(
      map(
        wrapped(
          'ESOCKET',
          Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
        ),
      ),
    ).toMatchObject({ code: 'TLS_ERROR' });
    expect(
      map(tediousError('Server requires encryption, set "encrypt" config option to true.', 'EENCRYPT')),
    ).toMatchObject({
      code: 'TLS_ERROR',
      hint: 'This server requires encryption. Choose TLS mode require or verify-full.',
    });
    expect(map(tediousError('Server did not negotiate encryption', 'EENCRYPT'))).toMatchObject({
      code: 'TLS_ERROR',
      hint: "This server can't encrypt. Mode disable reaches it only on this computer or through an SSH tunnel.",
    });
  });

  // Review of #452, item 1: a certificate that can't be checked is most often a local server's own.
  it('hints at Require when the certificate fails its check, wrapped by tedious or not', () => {
    const hint =
      'The server’s certificate couldn’t be checked. For a self-signed local server, choose TLS mode Require: it encrypts without checking the certificate.';
    for (const code of [
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'CERT_HAS_EXPIRED',
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ]) {
      const cause = Object.assign(new Error('certificate check failed'), { code });
      expect(map(wrapped('ESOCKET', cause)), code).toMatchObject({ code: 'TLS_ERROR', hint });
      expect(map(cause), code).toMatchObject({ code: 'TLS_ERROR', hint });
    }
    const protocol = Object.assign(new Error('wrong version number'), {
      code: 'ERR_SSL_WRONG_VERSION_NUMBER',
    });
    expect(map(wrapped('ESOCKET', protocol)).hint).toBeUndefined();
  });

  it("passes the egress gate's refusal on, with the redirect hint only for a redirect", () => {
    const denied = suiteError(
      'EGRESS_DENIED',
      'This connection may not reach cr4.database.windows.net:11002',
      {
        hint: "The gate's own hint",
      },
    );
    const redirected = Object.assign(
      new Error(
        'Failed to connect to cr4.database.windows.net:11002 (redirected from db.database.windows.net:1433) - x',
      ),
      { code: 'ESOCKET', cause: denied },
    );
    const mapped = map(redirected);
    expect(mapped).toMatchObject({ code: 'EGRESS_DENIED', message: denied.message });
    expect(mapped.hint).toMatch(/^Azure redirected this connection/);
    expect(map(wrapped('ESOCKET', denied))).toMatchObject({
      code: 'EGRESS_DENIED',
      hint: "The gate's own hint",
    });
  });

  it('maps cancels, timeouts, retryable conflicts and permissions', () => {
    expect(map(tediousError('Canceled.', 'ECANCEL'))).toMatchObject({ code: 'CANCELLED' });
    expect(map(serverError(1205, 'Transaction (Process ID 57) was deadlocked'))).toMatchObject({
      code: 'QUERY_ERROR',
      retryable: true,
      engineCode: '1205',
    });
    expect(map(serverError(1222, 'Lock request time out period exceeded.'))).toMatchObject({
      retryable: true,
    });
    expect(map(serverError(229, 'The SELECT permission was denied'))).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '229',
      retryable: false,
    });
  });

  it('describes any other server error', () => {
    expect(map(serverError(50000, 'boom', 1, { state: 3, class: 16, procName: 'p' }))).toMatchObject({
      code: 'QUERY_ERROR',
      message: 'boom',
      engineCode: '50000',
      detail: 'State 3, class 16, procedure p',
    });
  });

  it('places an error by its line, and by the token it names', () => {
    expect(map(serverError(2812, "Could not find stored procedure 'SELEC'."), 'SELEC 1').position).toEqual({
      offset: 0,
      line: 1,
      column: 1,
    });
    expect(
      map(serverError(102, "Incorrect syntax near 'x'.", 3), 'SELECT 1\nSELECT 2\nSELEC x').position,
    ).toEqual({ offset: 24, line: 3, column: 7 });
    expect(map(serverError(102, "Incorrect syntax near 'zz'.", 2), 'SELECT 1\n  SELEC 2').position).toEqual({
      offset: 9,
      line: 2,
      column: 1,
    });
    expect(map(serverError(102, 'x', 9), 'SELECT 1').position).toBeUndefined();
  });

  it('never carries the password', () => {
    const errors = [
      tediousError(`Login failed for user 'suite' with ${PASSWORD}.`, 'ELOGIN'),
      serverError(102, `Incorrect syntax near '${PASSWORD}'.`, 1, { procName: PASSWORD }),
      wrapped('ESOCKET', Object.assign(new Error(`socket hang up ${PASSWORD}`), { code: 'ECONNRESET' })),
      tediousError(`Canceled ${PASSWORD}`, 'ECANCEL'),
      suiteError('EGRESS_DENIED', `denied ${PASSWORD}`, { hint: PASSWORD, detail: PASSWORD }),
    ];
    for (const error of errors) {
      const mapped = map(error, `SELECT '${PASSWORD}'`);
      const text = JSON.stringify({ ...mapped.toJSON(), message: mapped.message });
      expect(text).not.toContain(PASSWORD);
    }
    expect(map(serverError(102, `near '${PASSWORD}'`)).message).toBe("near '[password]'");
  });
});
