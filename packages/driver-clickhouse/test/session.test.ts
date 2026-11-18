import { describe, expect, it } from 'vitest';

import { MAX_CATALOG_BYTES, OWNED_SETTINGS } from '../src/session';
import { fakeClickhouse, rowsReply } from './support/fake-clickhouse';
import { collect, connected } from './sessions';

// Plan §2.6: one statement per request, streamed in batches with backpressure, every value exact or the statement
// fails, and `readonly = 2` with every read (change 1).

const progress = (readRows: number, elapsedMs: number, extra: Record<string, string> = {}) => ({
  progress: {
    read_rows: String(readRows),
    read_bytes: String(readRows * 8),
    total_rows_to_read: '0',
    elapsed_ns: String(elapsedMs * 1e6),
    ...extra,
  },
});

describe('ClickhouseSession.execute', () => {
  it('hands rows on in batchSize chunks, and reads nothing more while onRows is pending', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => [String(i)]);
    const fake = fakeClickhouse({
      answer: (call) => (call.sql.startsWith('SELECT number') ? rowsReply([['n', 'UInt64']], rows) : null),
    });
    const session = await connected(fake);
    const batches: unknown[][][] = [];
    const pullsWhilePending: number[] = [];
    const opts = collect({
      batchSize: 3,
      onRows: async (batch) => {
        batches.push(batch);
        const before = fake.pulls();
        await new Promise((resolve) => setTimeout(resolve, 10));
        pullsWhilePending.push(fake.pulls() - before);
      },
    });
    const result = await session.execute('SELECT number FROM numbers(7)', opts);
    expect(batches).toEqual([[[0], [1], [2]], [[3], [4], [5]], [[6]]]);
    expect(pullsWhilePending.every((n) => n <= 1)).toBe(true);
    expect(opts.columns).toEqual([
      { name: 'n', typeName: 'UInt64', kind: 'bigint', nullable: false, source: null },
    ]);
    expect(result).toEqual({ returnedRows: true, rowsAffected: null, command: 'SELECT', lastInsertId: null });
  });

  it('fails a statement with its own FORMAT, with the hint (Review Focus 1)', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({ chunks: ['1\n'], headers: { 'x-clickhouse-format': 'CSV' } });
    await expect(session.execute('SELECT 1 FORMAT CSV', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      hint: 'Remove the FORMAT clause; Export writes CSV, JSON and other formats.',
    });
  });

  it('fails when a query’s SETTINGS change how values are sent, never showing a wrong value (Review Focus 1)', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    const hint = 'Remove the output_format_* and date_time_output_format settings.';
    fake.replyNext(rowsReply([['d', 'Decimal(38, 2)']], [[1.1]]));
    const decimal = collect();
    await expect(
      session.execute(
        "SELECT toDecimal128('1.10', 2) SETTINGS output_format_json_quote_decimals = 0",
        decimal,
      ),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', hint });
    expect(decimal.batches).toEqual([]);
    fake.replyNext(rowsReply([['t', 'DateTime64(9)']], [['2026-10-28 12:34:56.123456789']]));
    await expect(
      session.execute("SELECT now64(9) SETTINGS date_time_output_format = 'simple'", collect()),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', hint });
  });

  it('gives an INSERT its rows from the last progress, else from the summary header', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({ lines: [progress(0, 1, { written_rows: '3' }), progress(0, 2, { written_rows: '5' })] });
    expect(await session.execute('INSERT INTO t SELECT * FROM s', collect())).toMatchObject({
      command: 'INSERT',
      rowsAffected: 5,
      returnedRows: false,
    });
    fake.replyNext({
      chunks: [],
      headers: { 'x-clickhouse-summary': '{"written_rows":"2","read_rows":"0"}' },
    });
    expect(await session.execute('INSERT INTO t VALUES (1), (2)', collect())).toMatchObject({
      rowsAffected: 2,
    });
    expect(await session.execute('ALTER TABLE t DELETE WHERE a = 1', collect())).toMatchObject({
      command: 'ALTER TABLE',
      rowsAffected: null,
    });
  });

  it('adds the “Read … rows” notice after a read of more than a second, not before', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({ lines: [...rowsReply([['n', 'UInt8']], [[1]]).lines!, progress(1_234_567, 1500)] });
    const long = collect();
    await session.execute('SELECT 1', long);
    expect(long.notices).toEqual(['Read 1,234,567 rows (9.4 MiB) in 1.5 s.']);
    expect(long.progress.at(-1)).toEqual({
      readRows: 1_234_567,
      readBytes: 9_876_536,
      totalRows: null,
      elapsedMs: 1500,
    });
    fake.replyNext({ lines: [...rowsReply([['n', 'UInt8']], [[1]]).lines!, progress(10, 500)] });
    const short = collect();
    await session.execute('SELECT 1', short);
    expect(short.notices).toEqual([]);
  });

  it('turns totals and extremes into notices', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({
      lines: [...rowsReply([['n', 'UInt8']], [[1]]).lines!, { totals: [3] }, { min: [1] }, { max: [2] }],
    });
    const opts = collect();
    await session.execute('SELECT n FROM t GROUP BY n WITH TOTALS', opts);
    expect(opts.notices).toEqual(['Totals: [3]', 'Minimum: [1]', 'Maximum: [2]']);
  });

  it('runs one statement at a time, a trailing ; or \\G allowed', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await expect(session.execute('SELECT 1; SELECT 2', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: 'Run one statement at a time',
    });
    expect(fake.calls).toHaveLength(0);
    await session.execute('SELECT 1;', collect());
    await session.execute('SELECT 2\\G', collect());
    expect(fake.calls.map((c) => c.sql)).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('sends the driver’s settings with every request, and never a session_id', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake, {
      statementTimeoutMs: 2500,
      options: { settings: 'max_threads=4' },
    });
    await session.execute('SELECT 1', collect());
    await session.execute('CREATE TABLE t (a UInt8) ENGINE = Memory', collect());
    await session.run('SELECT 1');
    for (const call of fake.calls) {
      expect(call.settings).toMatchObject({ ...OWNED_SETTINGS, database: 'default', max_threads: '4' });
      expect(call.settings).not.toHaveProperty('session_id');
    }
    expect(fake.calls[0]?.settings.max_execution_time).toBe('3');
  });

  it('sends readonly = 2 with reads, EXPLAIN and catalog queries in a writable session, never with writes (change 1)', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    for (const sql of [
      'SELECT 1',
      'EXPLAIN SELECT 1',
      'SHOW TABLES',
      'INSERT INTO t VALUES (1)',
      'CREATE TABLE t (a UInt8) ENGINE = Memory',
    ])
      await session.execute(sql, collect());
    await session.run('SELECT name FROM system.databases');
    expect(fake.calls.map((c) => c.settings.readonly)).toEqual(['2', '2', '2', undefined, undefined, '2']);
    // A read that turns readonly off itself would be refused under readonly = 2: it goes without.
    await session.execute('SELECT 1 SETTINGS readonly = 0', collect());
    expect(fake.calls.at(-1)?.settings).not.toHaveProperty('readonly');
  });

  it('sends no readonly when the profile forbids it or already sets it', async () => {
    const constrained = fakeClickhouse();
    const session = await connected(constrained);
    (session.state as { readsAtReadonly: boolean }).readsAtReadonly = false;
    await session.execute('SELECT 1', collect());
    await session.run('SELECT 1');
    expect(constrained.calls.map((c) => c.settings.readonly)).toEqual([undefined, undefined]);
    const profile = fakeClickhouse({ readonly: 2 });
    const readOnly = await connected(profile);
    await readOnly.execute('SELECT 1', collect());
    expect(profile.calls[0]?.settings).not.toHaveProperty('readonly');
  });

  it('binds parameters as typed substitutions and URL parameters', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await session.execute('SELECT ? AS a, ? AS b', collect({ params: [1, 'x'] }));
    expect(fake.calls[0]?.sql).toBe('SELECT {p1:Int64} AS a, {p2:String} AS b');
    expect(fake.calls[0]?.settings).toMatchObject({ param_p1: '1', param_p2: 'x' });
  });

  it('places a syntax error in the text, and maps the server’s errors', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({
      error: {
        code: 62,
        message: 'Syntax error: failed at position 12 (line 2, col 5): x. Expected one of',
        type: 'SYNTAX_ERROR',
      },
    });
    await expect(session.execute('SELECT 1,\n  é x', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '62',
      position: { line: 2, column: 4, offset: 13 },
    });
    fake.replyNext({
      lines: [
        { meta: [{ name: 'n', type: 'UInt8' }] },
        { row: [1] },
        { exception: 'Code: 241. DB::Exception: Memory limit exceeded. (MEMORY_LIMIT_EXCEEDED)' },
      ],
    });
    await expect(session.execute('SELECT 1', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '241',
    });
  });

  it('is closed after close(), and aborts what is in flight', async () => {
    const fake = fakeClickhouse({ answer: (call) => (call.sql === 'SELECT 42' ? { hang: true } : null) });
    const session = await connected(fake);
    const running = session.execute('SELECT 42', collect());
    await new Promise((resolve) => setTimeout(resolve, 10));
    await session.close();
    await expect(running).rejects.toBeTruthy();
    await expect(session.execute('SELECT 1', collect())).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(session.isAlive()).toBe(false);
  });
});

describe('catalog reads (review of #511, L4)', () => {
  it('refuse an answer past MAX_CATALOG_BYTES, with a clear error', { timeout: 60_000 }, async () => {
    const line = `{"row":["${'x'.repeat(4 * 1024 * 1024)}"]}\n`;
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({
      chunks: [
        JSON.stringify({ meta: [{ name: 'name', type: 'String' }] }) + '\n',
        ...Array.from({ length: 17 }, () => line),
      ],
      headers: { 'x-clickhouse-format': 'JSONCompactEachRowWithProgress' },
    });
    await expect(session.run('SELECT name FROM system.tables')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: `The server’s catalog answer is larger than ${MAX_CATALOG_BYTES / 1024 / 1024} MiB, the most this connection reads.`,
    });
  });
});
