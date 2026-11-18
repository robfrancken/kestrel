import { ClickHouseError } from '@clickhouse/client-web';
import { suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { clickhouseError, TUNNEL_PORT_HINT, type ErrorContext } from '../src/errors';
import { httpStatusError } from '../src/fetch';
import { fakeClickhouse } from './support/fake-clickhouse';
import { params, PASSWORD, signal, ssl } from './support/params';
import { collect, connected } from './sessions';
import { connectClickhouse } from '../src/connect';

// Plan §2.3, §2.9 and §3: ClickHouse's errors as SuiteErrors, and the password in none of them.

const server = (code: number, message: string) =>
  new ClickHouseError({ code: String(code), message, type: 'SOME_ERROR' });
const map = (error: unknown, ctx: Partial<ErrorContext> = {}) =>
  clickhouseError(error, { sql: null, password: PASSWORD, ...ctx });
const network = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

describe('clickhouseError', () => {
  it('maps the server’s codes', () => {
    expect(map(server(516, 'Authentication failed'))).toMatchObject({
      code: 'AUTH_FAILED',
      engineCode: '516',
    });
    expect(httpStatusError(401).code).toBe('AUTH_FAILED');
    expect(httpStatusError(403).code).toBe('AUTH_FAILED');
    expect(map(server(81, 'Database x does not exist'))).toMatchObject({ code: 'DATABASE_NOT_FOUND' });
    expect(map(server(60, 'Unknown table expression identifier t'))).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '60',
      message: 'Unknown table expression identifier t',
    });
    expect(map(server(164, 'Cannot execute query in readonly mode'))).toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(map(server(159, 'Timeout exceeded'))).toMatchObject({ code: 'TIMEOUT' });
    expect(map(server(394, 'Query was cancelled'))).toMatchObject({ code: 'CANCELLED' });
    expect(map(server(202, 'Too many simultaneous queries'))).toMatchObject({
      code: 'QUERY_ERROR',
      retryable: true,
    });
    expect(map(server(252, 'Too many parts'))).toMatchObject({ code: 'QUERY_ERROR', retryable: true });
  });

  it('places a syntax error at its line and column, counting the column in UTF-8 bytes', () => {
    const error = map(server(62, 'Syntax error: failed at position 9 (line 2, col 5): x'), {
      sql: 'SELECT\n€ä x',
    });
    // `€` is three bytes and `ä` two: byte column 5 is the space after them.
    expect(error.position).toEqual({ line: 2, column: 3, offset: 9 });
    expect(map(server(62, 'Syntax error (line 9, col 1)'), { sql: 'SELECT' }).position).toBeUndefined();
    expect(map(server(62, 'Syntax error (line 1, col 1)')).position).toBeUndefined();
  });

  it('keeps the gate’s errors as they are', () => {
    const denied = suiteError('EGRESS_DENIED', 'Not allowed', { data: { host: 'x' } });
    expect(map(denied)).toBe(denied);
  });

  it('maps a network error to CONNECTION_REFUSED while connecting and CONNECTION_LOST after', () => {
    expect(map(network('ECONNREFUSED'), { connecting: true })).toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true,
    });
    expect(map(network('ETIMEDOUT'), { connecting: true })).toMatchObject({ code: 'CONNECTION_TIMEOUT' });
    expect(map(network('ECONNRESET'))).toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
    expect(map(new TypeError('fetch failed'))).toMatchObject({ code: 'CONNECTION_LOST' });
    expect(map(network('CERT_HAS_EXPIRED'), { connecting: true })).toMatchObject({ code: 'TLS_ERROR' });
  });

  it('hints at the HTTP port when a tunnelled connect is reset or isn’t answered in HTTP (Review Focus 5)', () => {
    for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'HPE_INVALID_CONSTANT'])
      expect(map(network(code), { connecting: true, tunnelHint: true }).hint).toBe(TUNNEL_PORT_HINT);
    expect(map(network('ECONNRESET'), { connecting: true }).hint).toBeUndefined();
    expect(map(network('ECONNREFUSED'), { connecting: true, tunnelHint: true }).hint).toBeUndefined();
    expect(map(network('ECONNRESET'), { tunnelHint: true }).hint).toBeUndefined();
  });

  it('names why the driver stopped a request', () => {
    expect(map(new Error('The user aborted a request.'), { cause: 'cancel' })).toMatchObject({
      code: 'CANCELLED',
    });
    expect(map(new Error('The user aborted a request.'), { cause: 'timeout' })).toMatchObject({
      code: 'TIMEOUT',
    });
    expect(map(new DOMException('aborted', 'AbortError'))).toMatchObject({ code: 'CANCELLED' });
  });
});

describe('the password in errors (the sink test)', () => {
  it('replaces it wherever it shows up', () => {
    const error = map(
      suiteError('QUERY_ERROR', `bad ${PASSWORD}`, { detail: PASSWORD, hint: `x${PASSWORD}` }),
    );
    expect(error).toMatchObject({ message: 'bad [password]', detail: '[password]', hint: 'x[password]' });
  });

  it('is in no message, detail or hint of a failed login, a server error, a cancel or a lost connection', async () => {
    const texts: string[] = [];
    const keep = (error: unknown) => texts.push(JSON.stringify(error), String((error as Error).message));
    // A failed login.
    const login = fakeClickhouse();
    login.replyNext({
      error: { code: 516, message: `suite: password ${PASSWORD} is incorrect`, status: 403 },
    });
    await connectClickhouse(params({ fetch: login.fetch }), signal()).catch(keep);
    // A server error and a stream's exception, both quoting it.
    const fake = fakeClickhouse({
      answer: (call) =>
        call.sql === 'SELECT 42'
          ? { hang: true }
          : call.sql === 'SELECT 43'
            ? {
                reject: Object.assign(new TypeError(`fetch failed ${PASSWORD}`), {
                  cause: { code: 'ECONNRESET' },
                }),
              }
            : null,
    });
    const session = await connected(fake);
    fake.replyNext({ error: { code: 60, message: `Unknown table ${PASSWORD}` } });
    await session.execute(`SELECT * FROM t WHERE p = '${PASSWORD}'`, collect()).catch(keep);
    fake.replyNext({
      lines: [{ meta: [] }, { exception: `Code: 1. DB::Exception: ${PASSWORD} (SOME_ERROR)` }],
    });
    await session.execute('SELECT 1', collect()).catch(keep);
    // A cancel.
    const running = session.execute('SELECT 42', collect()).catch(keep);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await session.cancel();
    await running;
    // A lost connection.
    await session.execute('SELECT 43', collect()).catch(keep);
    expect(texts).toHaveLength(10);
    for (const text of texts) expect(text).not.toContain(PASSWORD);
  });
});

describe('a tunnelled connect', () => {
  it('gets the HTTP port hint only when it may be one', async () => {
    const reset = network('ECONNRESET');
    const tunnel = fakeClickhouse({ answer: () => ({ reject: reset }) });
    await expect(
      connectClickhouse(
        params({ fetch: tunnel.fetch, host: '127.0.0.1', port: 40123, ssl: ssl('disable') }),
        signal(),
      ),
    ).rejects.toMatchObject({ hint: TUNNEL_PORT_HINT });
  });
});
