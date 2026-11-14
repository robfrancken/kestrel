import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { collect } from './sessions';
import { closeAll, connect, dropScratch, goneWithin, idOf, scratchDatabase } from './servers';

// WP 5.5 Task 3.3 against ClickHouse 26.8 (the dev run): state that survives between statements, streaming with a cap,
// and the errors for a query that changes how values are sent.

let db = '';
beforeAll(async () => {
  db = await scratchDatabase('clickhouse_execute');
});
afterAll(async () => {
  await closeAll();
  await dropScratch(db);
});

describe('execute: ClickHouse 26.8', () => {
  it('keeps USE and SET across statements (Review Focus 4)', async () => {
    const session = await connect();
    await session.execute(`USE \`${db}\``, collect());
    await session.execute('SET max_threads = 2', collect());
    const opts = collect();
    await session.execute("SELECT currentDatabase(), getSetting('max_threads')", opts);
    expect(opts.batches.flat()).toEqual([[db, 2]]);
    await expect(session.execute('CREATE TEMPORARY TABLE x (a UInt8)', collect())).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });

  it('streams numbers(100000000) until the caller’s cap stops it, and the server’s query ends (acceptance 2)', async () => {
    const session = await connect();
    const controller = new AbortController();
    let rows = 0;
    const opts = collect({
      signal: controller.signal,
      batchSize: 10_000,
      onRows: (batch) => {
        rows += batch.length;
        if (rows >= 200_000) controller.abort();
        return Promise.resolve();
      },
    });
    await expect(session.execute('SELECT number FROM numbers(100000000)', opts)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(rows).toBeGreaterThanOrEqual(200_000);
    expect(rows).toBeLessThan(100_000_000);
    expect(await goneWithin(idOf('SELECT number FROM numbers(100000000)'), 2000)).not.toBeNull();
  });

  it('fails a query whose SETTINGS or FORMAT change how values are sent (Review Focus 1)', async () => {
    const session = await connect();
    const hint = 'Remove the output_format_* and date_time_output_format settings.';
    await expect(
      session.execute(
        "SELECT toDecimal128('1.10', 2) SETTINGS output_format_json_quote_decimals = 0",
        collect(),
      ),
    ).rejects.toMatchObject({ hint });
    await expect(
      session.execute("SELECT now64(9) SETTINGS date_time_output_format = 'simple'", collect()),
    ).rejects.toMatchObject({ hint });
    await expect(session.execute('SELECT 1 FORMAT CSV', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });

  it('counts an INSERT’s rows, and reports progress for a long read', async () => {
    const session = await connect({ database: db });
    await session.execute('CREATE TABLE t (a UInt64) ENGINE = MergeTree ORDER BY a', collect());
    expect(await session.execute('INSERT INTO t SELECT number FROM numbers(1000)', collect())).toMatchObject({
      command: 'INSERT',
      rowsAffected: 1000,
    });
    const opts = collect();
    await session.execute(
      'SELECT count() FROM numbers_mt(2000000000) SETTINGS max_execution_time = 30',
      opts,
    );
    expect(opts.progress.length).toBeGreaterThan(0);
  });
});
