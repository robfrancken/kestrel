import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ExecuteResult } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { commandOf } from '../src/execute';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, signal } from './support';

// Running statements (WP 1.3 items 3 and 5): streaming with ack backpressure, exact values, results and
// transaction state.

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

async function open(): Promise<SqliteSession> {
  const session = await connectSqlite(params(), signal());
  sessions.push(session);
  return session;
}

interface Collected {
  columns: ColumnMeta[];
  batches: CellValue[][][];
  result: ExecuteResult;
}

async function exec(
  session: SqliteSession,
  sql: string,
  batchSize = 1000,
  params?: CellValue[],
): Promise<Collected> {
  const out = { columns: [] as ColumnMeta[], batches: [] as CellValue[][][] };
  const result = await session.execute(sql, {
    signal: signal(),
    batchSize,
    ...(params ? { params } : {}),
    onColumns: (columns) => (out.columns = columns),
    onRows: (rows) => {
      out.batches.push(rows);
      return Promise.resolve();
    },
  });
  return { ...out, result };
}

const rowsOf = (c: Collected) => c.batches.flat();

describe('commandOf', () => {
  it.each([
    ['select 1', 'SELECT'],
    ['  -- note\n insert into t values (1)', 'INSERT'],
    ['CREATE TABLE t (a)', 'CREATE TABLE'],
    ['create unique index i on t (a)', 'CREATE INDEX'],
    ['CREATE TEMP VIEW v AS SELECT 1', 'CREATE VIEW'],
    ['drop trigger if exists x', 'DROP TRIGGER'],
    ['ALTER TABLE t ADD COLUMN b', 'ALTER TABLE'],
    ['WITH c AS (SELECT 1) SELECT * FROM c', 'SELECT'],
    ['WITH c(x) AS (SELECT 1) INSERT INTO t SELECT x FROM c', 'INSERT'],
    ['pragma foreign_keys', 'PRAGMA'],
    ['', null],
  ])('%j → %s', (sql, command) => {
    expect(commandOf(sql)).toBe(command);
  });
});

describe('SqliteSession.execute', () => {
  it('streams columns once, then rows in batches of batchSize', async () => {
    const session = await open();
    const c = await exec(
      session,
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2500) SELECT x FROM n',
      1000,
    );
    expect(c.result).toEqual({
      returnedRows: true,
      rowsAffected: null,
      command: 'SELECT',
      lastInsertId: null,
    });
    expect(c.columns.map((col) => col.name)).toEqual(['x']);
    expect(c.batches.map((b) => b.length)).toEqual([1000, 1000, 500]);
    expect(rowsOf(c).at(-1)).toEqual([2500]);
  });

  it('waits for each onRows before sending the next batch', async () => {
    const session = await open();
    let busy = false;
    let overlaps = 0;
    let total = 0;
    await session.execute(
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 5000) SELECT x FROM n',
      {
        signal: signal(),
        batchSize: 100,
        onColumns: () => undefined,
        async onRows(rows) {
          if (busy) overlaps++;
          busy = true;
          total += rows.length;
          await new Promise((resolve) => setTimeout(resolve, 1));
          busy = false;
        },
      },
    );
    expect(overlaps).toBe(0);
    expect(total).toBe(5000);
  });

  it('calls onColumns for a query with no rows, and never onRows', async () => {
    const session = await open();
    const c = await exec(session, 'SELECT 1 AS a WHERE 0');
    expect(c.columns.map((col) => col.name)).toEqual(['a']);
    expect(c.batches).toEqual([]);
    expect(c.result.returnedRows).toBe(true);
  });

  it('maps values exactly: integers, bigints, reals, text, blobs and NULL', async () => {
    const session = await open();
    const c = await exec(
      session,
      "SELECT 42 AS i, 9007199254740993 AS big, -9223372036854775808 AS min, 1.5 AS r, 'é' AS t, X'00FF' AS b, NULL AS n",
    );
    expect(rowsOf(c)).toEqual([
      [
        42,
        { $t: 'bigint', v: '9007199254740993' },
        { $t: 'bigint', v: '-9223372036854775808' },
        1.5,
        'é',
        { $t: 'bytes', base64: 'AP8=' },
        null,
      ],
    ]);
    expect(c.columns.map((col) => col.kind)).toEqual([
      'number',
      'number',
      'number',
      'number',
      'text',
      'binary',
      'other',
    ]);
  });

  it('reports column kinds from declared types, and the source table and column', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, born DATE, ok BOOLEAN, data BLOB)');
    await exec(session, "INSERT INTO t VALUES (1, '2026-09-30', 1, X'01')");
    const c = await exec(session, 'SELECT id, born AS b, ok, data, id + 1 AS next FROM t');
    expect(c.columns.map((col) => [col.name, col.typeName, col.kind])).toEqual([
      ['id', 'INTEGER', 'number'],
      ['b', 'DATE', 'date'],
      ['ok', 'BOOLEAN', 'boolean'],
      ['data', 'BLOB', 'binary'],
      ['next', 'INTEGER', 'number'],
    ]);
    expect(c.columns[1]?.source).toEqual({ database: null, schema: null, table: 't', column: 'born' });
    expect(c.columns[4]?.source).toBeNull();
    expect(rowsOf(c)).toEqual([
      [1, { $t: 'date', v: '2026-09-30' }, true, { $t: 'bytes', base64: 'AQ==' }, 2],
    ]);
  });

  it('reports rowsAffected, lastInsertId and the command for writes', async () => {
    const session = await open();
    const create = await exec(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    expect(create.result).toEqual({
      returnedRows: false,
      rowsAffected: null,
      command: 'CREATE TABLE',
      lastInsertId: null,
    });
    const insert = await exec(session, "INSERT INTO t (name) VALUES ('a'), ('b')");
    expect(insert.result).toEqual({
      returnedRows: false,
      rowsAffected: 2,
      command: 'INSERT',
      lastInsertId: '2',
    });
    const update = await exec(session, "UPDATE t SET name = 'c'");
    expect(update.result).toMatchObject({ rowsAffected: 2, command: 'UPDATE', lastInsertId: null });
    const big = await exec(session, "INSERT INTO t VALUES (9007199254740993, 'big')");
    expect(big.result.lastInsertId).toBe('9007199254740993');
  });

  it('streams RETURNING rows and counts the changed rows', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    const c = await exec(session, "INSERT INTO t (name) VALUES ('a'), ('b') RETURNING id, name");
    expect(rowsOf(c)).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
    expect(c.result).toMatchObject({ returnedRows: true, rowsAffected: 2, command: 'INSERT' });
  });

  it('tracks the transaction state from db.inTransaction', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (a)');
    expect(session.transactionState()).toBe('idle');
    await exec(session, 'BEGIN');
    expect(session.transactionState()).toBe('active');
    await exec(session, 'INSERT INTO t VALUES (1)');
    await expect(exec(session, 'SELEC 1')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(session.transactionState()).toBe('active');
    await exec(session, 'COMMIT');
    expect(session.transactionState()).toBe('idle');
  });

  it('rejects syntax errors with QUERY_ERROR and keeps the session usable', async () => {
    const session = await open();
    await expect(exec(session, 'SELEC 1')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await expect(exec(session, 'SELECT 1; SELECT 2')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(rowsOf(await exec(session, 'SELECT 1'))).toEqual([[1]]);
  });

  it('stops streaming when onRows throws, rejects with that error, and stays usable', async () => {
    const session = await open();
    const boom = new Error('consumer failed');
    await expect(
      session.execute('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n', {
        signal: signal(),
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.reject(boom),
      }),
    ).rejects.toBe(boom);
    expect(rowsOf(await exec(session, 'SELECT 2'))).toEqual([[2]]);
  });

  it('rejects with the error when onColumns throws, without an uncaught exception', async () => {
    const session = await open();
    const boom = new Error('store full');
    await expect(
      session.execute('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n', {
        signal: signal(),
        batchSize: 10,
        onColumns: () => {
          throw boom;
        },
        onRows: () => Promise.resolve(),
      }),
    ).rejects.toBe(boom);
    expect(rowsOf(await exec(session, 'SELECT 4'))).toEqual([[4]]);
  });

  it('rejects with the error when onRows throws synchronously', async () => {
    const session = await open();
    const boom = new Error('sync failure');
    await expect(
      session.execute('SELECT 1 UNION ALL SELECT 2', {
        signal: signal(),
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => {
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expect(rowsOf(await exec(session, 'SELECT 5'))).toEqual([[5]]);
  });

  it('commits a write outside a transaction, as autocommit would', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (a)');
    await exec(session, 'INSERT INTO t VALUES (1)');
    expect(session.transactionState()).toBe('idle');
    expect(rowsOf(await exec(session, 'SELECT count(*) FROM t'))).toEqual([[1]]);
  });

  it('rejects a write in a read-only session with READ_ONLY_VIOLATION', async () => {
    const session = await connectSqlite(params({ readOnly: true }), signal());
    sessions.push(session);
    await expect(exec(session, 'CREATE TABLE t (a)')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });
});

describe('SqliteSession.execute with bound values (WP 5.13)', () => {
  it('binds every kind and reads it back', async () => {
    const session = await open();
    await exec(
      session,
      'CREATE TABLE v (i INTEGER, r REAL, t TEXT, b BLOB, n, big INTEGER, flag INTEGER, j TEXT)',
    );
    const inserted = await exec(session, 'INSERT INTO v VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 1000, [
      42,
      1.5,
      'héllo 🦄',
      { $t: 'bytes', base64: 'AP8Q' },
      null,
      { $t: 'bigint', v: '9223372036854775807' },
      true,
      { $t: 'json', v: '{"a": [1, 2]}' },
    ]);
    expect(inserted.result.rowsAffected).toBe(1);
    const c = await exec(session, 'SELECT * FROM v');
    expect(rowsOf(c)).toEqual([
      [
        42,
        1.5,
        'héllo 🦄',
        { $t: 'bytes', base64: 'AP8Q' },
        null,
        { $t: 'bigint', v: '9223372036854775807' },
        1,
        '{"a": [1, 2]}',
      ],
    ]);
  });

  it('binds an integer as INTEGER and a fraction as REAL, as literal() writes them', async () => {
    const session = await open();
    const c = await exec(session, 'SELECT typeof(?), typeof(?), typeof(?), typeof(?)', 1000, [
      5,
      5.5,
      'x',
      null,
    ]);
    expect(rowsOf(c)).toEqual([['integer', 'real', 'text', 'null']]);
  });

  it('a quote, a semicolon and -- stay one value', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    const value = "x'); DROP TABLE t; --";
    await exec(session, 'INSERT INTO t (id, name) VALUES (?, ?)', 1000, [1, value]);
    const c = await exec(session, 'SELECT name, (SELECT count(*) FROM t) FROM t WHERE id = ?', 1000, [1]);
    expect(rowsOf(c)).toEqual([[value, 1]]);
  });

  it("a count mismatch is the engine's error", async () => {
    const session = await open();
    await expect(exec(session, 'SELECT ?, ?', 1000, [1])).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await expect(exec(session, 'SELECT ?', 1000, [1, 2])).rejects.toMatchObject({ code: 'QUERY_ERROR' });
  });

  it('refuses an unbindable value before the statement runs', async () => {
    const session = await open();
    await exec(session, 'CREATE TABLE t (a)');
    await expect(
      exec(session, 'INSERT INTO t VALUES (?)', 1000, [{ $t: 'array', v: [1] }]),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue' } });
    expect(rowsOf(await exec(session, 'SELECT count(*) FROM t'))).toEqual([[0]]);
  });
});
