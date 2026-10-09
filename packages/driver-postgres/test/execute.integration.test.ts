import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PostgresSession } from '../src/session';
import { run, scratchDatabase, SERVERS, type Server } from './support';

describe.each(SERVERS)('execute on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let session: PostgresSession;

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-execute');
    session = await db.connect();
    for (const sql of [
      'CREATE TABLE items (id integer PRIMARY KEY, name text NOT NULL, note varchar(20))',
      `INSERT INTO items SELECT g, 'item ' || g, NULL FROM generate_series(1, 2500) g`,
      `CREATE TYPE mood AS ENUM ('sad', 'happy')`,
      'CREATE DOMAIN positive AS integer CHECK (VALUE > 0)',
    ])
      await run(session, sql);
  });
  afterAll(async () => {
    await session.close();
    await db.drop();
  });

  it('streams a SELECT in batches, columns first', async () => {
    const out = await run(session, 'SELECT id, name FROM items ORDER BY id', { batchSize: 1000 });
    expect(out.columnCalls).toBe(1);
    expect(out.batches).toBe(3);
    expect(out.rows).toHaveLength(2500);
    expect(out.rows[0]).toEqual([1, 'item 1']);
    expect(out.result).toEqual({
      returnedRows: true,
      rowsAffected: 2500,
      command: 'SELECT',
      lastInsertId: null,
    });
  });

  it('reports column types, sources and nullability', async () => {
    const out = await run(
      session,
      `SELECT i.id, i.name, i.note, 1 + 1 AS two, 'happy'::mood AS m, ARRAY['sad']::mood[] AS ms, 5::positive AS p
       FROM items i WHERE false`,
    );
    expect(out.result.returnedRows).toBe(true);
    expect(out.rows).toEqual([]);
    expect(out.columns).toEqual([
      {
        name: 'id',
        typeName: 'int4',
        kind: 'number',
        nullable: false,
        source: { database: db.name, schema: 'public', table: 'items', column: 'id' },
      },
      {
        name: 'name',
        typeName: 'text',
        kind: 'text',
        nullable: false,
        source: { database: db.name, schema: 'public', table: 'items', column: 'name' },
      },
      {
        name: 'note',
        typeName: 'varchar',
        kind: 'text',
        nullable: true,
        source: { database: db.name, schema: 'public', table: 'items', column: 'note' },
      },
      { name: 'two', typeName: 'int4', kind: 'number', nullable: null, source: null },
      { name: 'm', typeName: 'mood', kind: 'enum', nullable: null, source: null },
      { name: 'ms', typeName: 'mood[]', kind: 'array', nullable: null, source: null },
      // RowDescription reports a domain's base type.
      { name: 'p', typeName: 'int4', kind: 'number', nullable: null, source: null },
    ]);
  });

  it.each([
    ['WITH', 'WITH x AS (SELECT 1 AS a) SELECT a FROM x', [[1]]],
    ['SHOW', 'SHOW DateStyle', [['ISO, MDY']]],
    [
      'VALUES',
      `VALUES (1, 'a'), (2, 'b')`,
      [
        [1, 'a'],
        [2, 'b'],
      ],
    ],
    ['TABLE', 'TABLE items LIMIT 1', [[1, 'item 1', null]]],
  ])('streams %s through the cursor', async (_kind, sql, rows) => {
    const out = await run(session, sql);
    expect(out.result.returnedRows).toBe(true);
    expect(out.columnCalls).toBe(1);
    expect(out.rows).toEqual(rows);
  });

  it('streams EXPLAIN', async () => {
    const out = await run(session, 'EXPLAIN SELECT * FROM items');
    expect(out.result.returnedRows).toBe(true);
    expect(out.columns[0]?.name).toBe('QUERY PLAN');
    expect(out.rows[0]?.[0]).toEqual(expect.stringContaining('Seq Scan'));
  });

  it('returns rows from INSERT, UPDATE and DELETE … RETURNING, in batches', async () => {
    const insert = await run(
      session,
      `INSERT INTO items SELECT g, 'new', NULL FROM generate_series(10001, 10005) g RETURNING id`,
      { batchSize: 2 },
    );
    expect(insert.result).toMatchObject({ returnedRows: true, rowsAffected: 5, command: 'INSERT' });
    expect(insert.batches).toBe(3);
    expect(insert.rows.flat()).toEqual([10001, 10002, 10003, 10004, 10005]);
    const update = await run(session, `UPDATE items SET note = 'x' WHERE id > 10000 RETURNING id, note`);
    expect(update.result).toMatchObject({ returnedRows: true, rowsAffected: 5, command: 'UPDATE' });
    const del = await run(session, 'DELETE FROM items WHERE id > 10000 RETURNING id');
    expect(del.result).toMatchObject({ returnedRows: true, rowsAffected: 5, command: 'DELETE' });
  });

  it('reports command and rows affected for statements without rows', async () => {
    const insert = await run(session, `INSERT INTO items VALUES (20001, 'a', NULL), (20002, 'b', NULL)`);
    expect(insert).toMatchObject({ columnCalls: 0, batches: 0 });
    expect(insert.result).toEqual({
      returnedRows: false,
      rowsAffected: 2,
      command: 'INSERT',
      lastInsertId: null,
    });
    expect((await run(session, 'DELETE FROM items WHERE id > 20000')).result.rowsAffected).toBe(2);
    expect((await run(session, 'CREATE TABLE t2 (a int)')).result).toEqual({
      returnedRows: false,
      rowsAffected: null,
      command: 'CREATE TABLE',
      lastInsertId: null,
    });
    expect((await run(session, '')).result).toMatchObject({ returnedRows: false, command: null });
  });

  it('passes notices to onNotice', async () => {
    const out = await run(session, `DO $$ BEGIN RAISE NOTICE 'hello %', 42; END $$`);
    expect(out.notices).toEqual(['hello 42']);
    expect(out.result.command).toBe('DO');
  });

  it('rejects COPY FROM STDIN and COPY TO STDOUT with UNSUPPORTED and a hint', async () => {
    for (const sql of ['COPY items FROM STDIN', ' -- c\n copy items (id) to stdout with csv']) {
      const error: unknown = await run(session, sql).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'UNSUPPORTED' });
      expect((error as { hint?: string }).hint).toMatch(/\S/);
    }
    expect((await run(session, 'SELECT 1')).rows).toEqual([[1]]);
  });

  it('follows the transaction state', async () => {
    const s = await db.connect();
    try {
      expect(s.transactionState()).toBe('idle');
      await run(s, 'BEGIN');
      expect(s.transactionState()).toBe('active');
      await run(s, 'SELECT 1/0').catch(() => undefined);
      expect(s.transactionState()).toBe('failed');
      await run(s, 'ROLLBACK');
      expect(s.transactionState()).toBe('idle');
    } finally {
      await s.close();
    }
  });

  it('maps a server error to QUERY_ERROR and stays usable', async () => {
    await expect(run(session, 'SELECT * FROM no_such_table')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '42P01',
    });
    expect((await run(session, 'SELECT 2')).rows).toEqual([[2]]);
  });

  it('stops when the signal aborts while rows are being consumed', async () => {
    const controller = new AbortController();
    const error: unknown = await run(session, 'SELECT g FROM generate_series(1, 100000) g', {
      signal: controller.signal,
      batchSize: 100,
      onRows: () => {
        controller.abort();
        return Promise.resolve();
      },
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'CANCELLED' });
    expect((await run(session, 'SELECT 3')).rows).toEqual([[3]]);
  });

  // WP 1.1 acceptance criterion 6: 1,000,000 rows of ~200 bytes is ~200 MB of row text alone, so a driver that
  // buffered the result instead of awaiting onRows would blow far past the 100 MB budget.
  it('keeps memory bounded over 1,000,000 rows with a slow consumer (backpressure)', async () => {
    // The JS heap plus buffers, not RSS: macOS compresses memory, so RSS hides a buffered result (a probe that kept
    // every row grew ~300 MB here while RSS stayed under 100 MB).
    const used = () => {
      const m = process.memoryUsage();
      return m.heapUsed + m.external + m.arrayBuffers;
    };
    const before = used();
    let peak = before;
    let rows = 0;
    let batches = 0;
    await run(session, `SELECT g, repeat('x', 200) AS pad FROM generate_series(1, 1000000) g`, {
      batchSize: 1000,
      async onRows(batch) {
        rows += batch.length;
        if (++batches % 20 === 0) peak = Math.max(peak, used());
        await new Promise((resolve) => setTimeout(resolve, 2));
      },
    });
    expect(rows).toBe(1_000_000);
    expect(peak - before).toBeLessThan(100 * 1024 * 1024);
  }, 180_000);
});
