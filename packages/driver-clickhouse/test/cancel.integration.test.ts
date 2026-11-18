import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cancelClickhouse } from '../src/cancel';
import { openClient } from '../src/client';
import { endpointOf } from '../src/endpoint';
import { OWNED_SETTINGS } from '../src/session';
import { collect } from './sessions';
import {
  closeAll,
  connect,
  dropScratch,
  goneWithin,
  idOf,
  running,
  scratchDatabase,
  serverParams,
} from './servers';

// WP 5.5 Task 3.4 against ClickHouse 26.8 (the dev run): cancel stops a read and a write within 2 s (acceptance 2,
// Review Focus 6), and a read stops on the server when its request closes, because it carries readonly = 2 (change
// 1). The statements are bounded, so a KILL QUERY that fails can't fill the Docker disk (change 10).

const AGGREGATE = 'SELECT count() FROM numbers_mt(1e12) SETTINGS max_execution_time = 30';
const SLOW_WRITE = 'INSERT INTO t SELECT sleepEachRow(1) FROM numbers(30) SETTINGS max_block_size = 1';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let db = '';
beforeAll(async () => {
  db = await scratchDatabase('clickhouse_cancel');
});
afterAll(async () => {
  await closeAll();
  await dropScratch(db);
});

describe('cancel: ClickHouse 26.8', () => {
  it('stops the 1e12 aggregate within 2 s, gone from system.processes (acceptance 2)', async () => {
    const session = await connect();
    const statement = session.execute(AGGREGATE, collect());
    await wait(1000);
    const id = idOf(AGGREGATE);
    expect(await running(id)).toBe(true);
    const started = Date.now();
    await cancelClickhouse(session);
    await expect(statement).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await goneWithin(id, 2000 - (Date.now() - started))).not.toBeNull();
  });

  it('stops a write through KILL QUERY within 2 s (Review Focus 6)', async () => {
    const session = await connect({ database: db });
    await session.execute('CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY tuple()', collect());
    const statement = session.execute(SLOW_WRITE, collect());
    await wait(1000);
    const id = idOf(SLOW_WRITE);
    const started = Date.now();
    await cancelClickhouse(session);
    await expect(statement).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await goneWithin(id, 2000 - (Date.now() - started))).not.toBeNull();
  });

  it('stops a read whose request is aborted, with no KILL QUERY: it carried readonly = 2 (change 1)', async () => {
    const params = serverParams();
    const client = openClient(params, endpointOf(params), () => null);
    const controller = new AbortController();
    const id = crypto.randomUUID();
    const answer = await client.exec(AGGREGATE, {
      queryId: id,
      settings: { ...OWNED_SETTINGS, readonly: '2' },
      signal: controller.signal,
    });
    void answer.body.cancel().catch(() => undefined);
    await wait(1000);
    controller.abort();
    expect(await goneWithin(id, 2000)).not.toBeNull();
  });

  it('times a statement out with TIMEOUT, and the session goes on', async () => {
    const session = await connect({ statementTimeoutMs: 1000 });
    const started = Date.now();
    await expect(session.execute(AGGREGATE, collect())).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(3000);
    await expect(session.execute('SELECT 1', collect())).resolves.toMatchObject({ returnedRows: true });
  });
});
