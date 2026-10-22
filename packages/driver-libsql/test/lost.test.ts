import type { CellValue } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { libsqlDescriptor } from '../src';
import { MAX_RESPONSE_BYTES } from '../src/fetch';
import { KEEPALIVE_MS } from '../src/session';
import { createFakeSqld, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// A stream lost inside a transaction (the security review of #251). The server rolls the transaction back when it
// drops the stream, so a later statement must never run on a new stream, where it would commit on its own and leave
// ROLLBACK with nothing to undo. Whatever ended the stream (a failed keep-alive, an HTTP error, the size cap), the
// session reports CONNECTION_LOST and is dead, so the core reconnects it and tells the user the transaction is gone.

let fake: FakeSqld;
let session: DriverSession;

const run = (target: DriverSession, sql: string) => {
  const rows: CellValue[][] = [];
  return target
    .execute(sql, {
      signal: signal(),
      batchSize: 100,
      onColumns: () => undefined,
      onRows: (batch) => Promise.resolve(void rows.push(...batch)),
    })
    .then(() => rows);
};

/** Rows committed to `t`, read through a session of its own. */
async function committed(): Promise<CellValue[][]> {
  const other = await libsqlDescriptor.connect(params(fake), signal());
  try {
    return await run(other, 'SELECT a FROM t ORDER BY a');
  } finally {
    await other.close();
  }
}

/** Pipeline requests that opened a new stream (no baton) since `from`. */
const newStreamsSince = (from: number): number =>
  fake.requests.slice(from).filter((r) => r.method === 'POST' && !/"baton":"/.test(r.body)).length;

const tooLarge = (): Response => {
  const chunk = new Uint8Array(1024 * 1024).fill(0x20);
  return new Response(
    new ReadableStream({
      pull(controller) {
        controller.enqueue(chunk);
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  fake = createFakeSqld({ token: TOKEN, now: () => Date.now() });
  session = await libsqlDescriptor.connect(params(fake), signal());
  await run(session, 'CREATE TABLE t (a)');
  await run(session, 'BEGIN');
  await run(session, 'INSERT INTO t VALUES (1)');
});
afterEach(async () => {
  await session.close();
  fake.close();
  vi.useRealTimers();
});

describe('a stream lost inside a transaction', () => {
  it('after a failed keep-alive: the next statement is CONNECTION_LOST, and runs nowhere', async () => {
    fake.replyNext(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }));
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS + 100);
    expect(session.isAlive()).toBe(false);
    const sent = fake.requests.length;
    await expect(run(session, 'INSERT INTO t VALUES (2)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(newStreamsSince(sent)).toBe(0);
    expect(session.transactionState()).toBe('idle');
    expect(await committed()).toEqual([]);
  });

  it('after a keep-alive the server refused (STREAM_EXPIRED)', async () => {
    fake.expireStreams();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS + 100);
    const sent = fake.requests.length;
    await expect(run(session, 'INSERT INTO t VALUES (2)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(newStreamsSince(sent)).toBe(0);
    expect(await committed()).toEqual([]);
  });

  it('after an HTTP 500: that statement and the next are CONNECTION_LOST, and nothing commits', async () => {
    fake.replyNext(
      new Response('upstream broke', { status: 500, headers: { 'content-type': 'text/plain' } }),
    );
    const sent = fake.requests.length;
    await expect(run(session, 'INSERT INTO t VALUES (2)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    await expect(run(session, 'INSERT INTO t VALUES (3)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(newStreamsSince(sent)).toBe(0);
    expect(session.isAlive()).toBe(false);
    expect(await committed()).toEqual([]);
  });

  it('after an answer over the size cap', { timeout: 20_000 }, async () => {
    expect(MAX_RESPONSE_BYTES).toBe(64 * 1024 * 1024);
    fake.replyNext(tooLarge());
    const error = await run(session, 'SELECT a FROM t').then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'CONNECTION_LOST' });
    expect(JSON.stringify(error)).toContain('64 MB');
    const sent = fake.requests.length;
    await expect(run(session, 'INSERT INTO t VALUES (2)')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(newStreamsSince(sent)).toBe(0);
    expect(await committed()).toEqual([]);
  });

  it('outside a transaction, an HTTP 500 only fails that statement: the next runs on a new stream', async () => {
    await run(session, 'COMMIT');
    fake.replyNext(
      new Response('upstream broke', { status: 500, headers: { 'content-type': 'text/plain' } }),
    );
    await expect(run(session, 'INSERT INTO t VALUES (2)')).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
    });
    expect(session.isAlive()).toBe(true);
    await run(session, 'INSERT INTO t VALUES (3)');
    expect(await committed()).toEqual([[1], [3]]);
  });
});
