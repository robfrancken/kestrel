import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectDuckdb, type DuckdbSession } from '../src/session';
import { params, run } from './support';

// WP 5.4 plan §2.7: results stream in batches with awaited backpressure, and an abandoned result never blocks the
// connection (DuckDB 2.0 blocks it until the result is closed).

let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), new AbortController().signal);
});
afterAll(() => session.close());

const BIG = 'SELECT i, i::VARCHAR AS s FROM range(100000) t(i)';

describe('streaming', () => {
  it('sends the rows in batches of batchSize, one onRows at a time', { timeout: 30_000 }, async () => {
    let busy = false;
    let overlapping = 0;
    let total = 0;
    let calls = 0;
    await session.execute(BIG, {
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => undefined,
      async onRows(rows) {
        if (busy) overlapping++;
        busy = true;
        calls++;
        total += rows.length;
        expect(rows.length).toBeLessThanOrEqual(1000);
        await new Promise((resolve) => setTimeout(resolve, 0));
        busy = false;
      },
    });
    expect(total).toBe(100000);
    expect(calls).toBe(100);
    expect(overlapping).toBe(0);
  });

  it('closes a result abandoned by an abort, so the next statement runs', async () => {
    const controller = new AbortController();
    await expect(
      session.execute(BIG, {
        signal: controller.signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows: () => {
          controller.abort();
          return Promise.resolve();
        },
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
  });

  it('closes a result whose onRows failed, and passes the failure on', async () => {
    const failure = new Error('the store is full');
    await expect(
      session.execute(BIG, {
        signal: new AbortController().signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows: () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure);
    expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
  });
});
