import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { DuckDBConnection } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectDuckdb, type DuckdbSession } from '../src/session';
import { FIXTURES, params, run, tempDir } from './support';

// WP 5.4 plan §2.7: one statement per execute, results, transactions, read-only sessions, and the calls the driver
// refuses because they break the whole instance.

const signal = new AbortController().signal;
const dir = tempDir();
const file = join(dir, 'shop.duckdb');
let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params({ file, options: { create: 'true' } }), signal);
  await run(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name VARCHAR)');
  await run(session, 'CREATE SEQUENCE s');
});
afterAll(() => session.close());

describe('execute', () => {
  it('reports what a statement did', async () => {
    expect((await run(session, "INSERT INTO t VALUES (1, 'a'), (2, 'b')")).result).toEqual({
      returnedRows: false,
      rowsAffected: 2,
      command: 'INSERT',
      lastInsertId: null,
    });
    expect((await run(session, 'CREATE TABLE u (a INTEGER)')).result).toMatchObject({
      returnedRows: false,
      rowsAffected: null,
      command: 'CREATE TABLE',
    });
    const select = await run(session, 'SELECT id, name FROM t ORDER BY id');
    expect(select.result).toMatchObject({ returnedRows: true, command: 'SELECT' });
    expect(select.rows).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
    expect(select.columns.map((c) => [c.name, c.kind])).toEqual([
      ['id', 'number'],
      ['name', 'text'],
    ]);
    const returning = await run(session, "UPDATE t SET name = 'c' WHERE id = 2 RETURNING id, name");
    expect(returning.rows).toEqual([[2, 'c']]);
    // With RETURNING, DuckDB answers rows rather than a count: each row returned is a row changed.
    expect(returning.result).toMatchObject({ returnedRows: true, rowsAffected: 1, command: 'UPDATE' });
    // A MERGE with RETURNING too: an agent's write is capped by this count (#448).
    const merged = await run(
      session,
      "MERGE INTO t USING (SELECT 1 AS id) s ON t.id = s.id WHEN MATCHED THEN UPDATE SET name = 'm' RETURNING id",
    );
    expect(merged.rows).toEqual([[1]]);
    expect(merged.result).toMatchObject({ returnedRows: true, rowsAffected: 1, command: 'MERGE' });
    expect((await run(session, 'SELECT 1 AS one UNION ALL SELECT 2')).result.rowsAffected).toBeNull();
  });

  it('runs one statement at a time', async () => {
    await expect(run(session, 'SELECT 1; DROP TABLE t')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    // DuckDB runs a PIVOT without an IN list as two statements, the first one its own: it stays refused, with a fix.
    await expect(run(session, 'PIVOT t ON name USING count(*)')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      hint: expect.stringContaining('IN (') as string,
    });
    await expect(run(session, "PIVOT t ON name IN ('a', 'c') USING count(*)")).resolves.toBeDefined();
    expect((await run(session, 'SELECT count(*) FROM t')).rows).toEqual([[2]]);
  });

  it("refuses the calls that change the whole instance's logging or parser", async () => {
    const logs = join(dir, 'logs');
    for (const sql of [
      `CALL enable_logging(storage := 'file', storage_path := '${logs}')`,
      `SELECT * FROM enable_logging(storage := 'file', storage_path := '${logs}')`,
      'SELECT * FROM main."ENABLE_PEG_PARSER"()',
      'CALL disable_logging()',
      'CALL truncate_duckdb_logs()',
      'FROM disable_peg_parser()',
      'SELECT * FROM enable_profiling()',
      // Indirect: SQL built as text and run by DuckDB itself.
      `FROM query('FROM enable_logging(storage := ''file'', storage_path := ''${logs}'')')`,
      `SELECT * FROM query($$FROM enable_logging(storage := 'memory')$$)`,
      "SELECT * FROM query_table('t')",
      "SELECT * FROM json_execute_serialized_sql(json_serialize_sql('SELECT 1'))",
      "PRAGMA json_execute_serialized_sql('{}')",
    ])
      await expect(run(session, sql), sql).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(existsSync(logs)).toBe(false);
    expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
  });

  it('keeps settings per session: SET GLOBAL and RESET GLOBAL are refused', async () => {
    for (const sql of [
      "SET GLOBAL TimeZone = 'UTC'",
      'RESET GLOBAL TimeZone',
      "set  global timezone = 'UTC'",
    ])
      await expect(run(session, sql), sql).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(run(session, "SET TimeZone = 'UTC'")).resolves.toBeDefined();
  });

  it('closes during a running statement: the statement ends, then the instance closes', async () => {
    const closing = await connectDuckdb(params({ file }), signal);
    const running = run(closing, 'SELECT count(*) FROM range(30000000000) t(i) WHERE hash(i) % 7 = 0').then(
      () => 'finished',
      (error: { code?: string }) => error.code,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = Date.now();
    await closing.close();
    expect(await running).toBe('CANCELLED');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('closes during a catalog query: the query ends, then the connection closes (review of #253)', async () => {
    // Closing the connection under DuckDB's runAndReadAll deadlocks one of libuv's threads for good.
    const closing = await connectDuckdb(params({ file }), signal);
    const running = closing.run('SELECT count(*) FROM range(30000000000) t(i) WHERE hash(i) % 7 = 0').then(
      () => 'finished',
      () => 'stopped',
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const started = Date.now();
    await closing.close();
    expect(await running).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(closing.run('SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    await expect(closing.currentSchema()).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('closes while a consumer never takes its rows: the statement ends, then the connection closes', async () => {
    const closing = await connectDuckdb(params({ file }), signal);
    const running = closing
      .execute('SELECT i FROM range(10) t(i)', {
        signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => new Promise<void>(() => undefined),
      })
      .then(
        () => 'finished',
        (error: { code?: string }) => error.code,
      );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    await closing.close();
    expect(await running).toBe('CANCELLED');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('closes while a statement is still being read or prepared: nothing runs after (review of #253)', async () => {
    const closing = await connectDuckdb(params({ file }), signal);
    const { connection } = closing as unknown as { connection: DuckDBConnection };
    const extract = connection.extractStatements.bind(connection);
    let resume = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const spy = vi.spyOn(connection, 'extractStatements').mockImplementation(async (sql) => {
      await held;
      return extract(sql);
    });
    const running = run(closing, "INSERT INTO t VALUES (99, 'after close')");
    const closed = closing.close();
    resume();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await closed;
    spy.mockRestore();
    expect((await run(session, 'SELECT count(*) FROM t WHERE id = 99')).rows).toEqual([[0]]);
  });

  it('refuses the pragmas that print each statement to the core’s output (review of #253)', async () => {
    for (const sql of [
      'PRAGMA enable_profiling',
      'pragma Enable_Profile',
      'PRAGMA "enable_profiling"',
      'CALL enable_profile()',
      'PRAGMA enable_progress_bar',
      'PRAGMA enable_print_progress_bar',
    ])
      await expect(run(session, sql), sql).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('knows its database and schema, and switches schema', async () => {
    expect(await session.currentDatabase()).toBe('shop');
    expect(await session.currentSchema()).toBe('main');
    await run(session, 'CREATE SCHEMA other');
    await session.setSchema?.('other');
    expect(await session.currentSchema()).toBe('other');
    await session.setSchema?.('main');
  });

  it('reports the DuckDB version', () => {
    expect(session.server).toEqual({ version: 'DuckDB 1.5.6', versionNumber: 1005006, flavor: null });
  });
});

describe('transactions', () => {
  it('tracks BEGIN, COMMIT and ROLLBACK', async () => {
    expect(session.transactionState()).toBe('idle');
    await run(session, 'BEGIN');
    expect(session.transactionState()).toBe('active');
    await run(session, "INSERT INTO t VALUES (10, 'x')");
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
    expect((await run(session, 'SELECT count(*) FROM t WHERE id = 10')).rows).toEqual([[0]]);
  });

  it('reports a transaction DuckDB aborted, and ROLLBACK ends it', async () => {
    await run(session, 'BEGIN');
    await expect(run(session, "INSERT INTO t VALUES (1, 'dup')")).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    expect(['active', 'failed']).toContain(session.transactionState());
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });

  it('has no SAVEPOINT, as its capabilities say (savepoints: false)', async () => {
    // A DuckDB that adds them fails this: the capability can go then.
    await run(session, 'BEGIN');
    for (const sql of ['SAVEPOINT a', 'RELEASE SAVEPOINT a', 'ROLLBACK TO SAVEPOINT a'])
      await expect(run(session, sql)).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });
});

describe('read-only sessions', () => {
  it('can only read, on a file another session holds read-write', async () => {
    const reader = await connectDuckdb(params({ file, readOnly: true }), signal);
    try {
      await expect(run(reader, "FROM query('SELECT nextval(''s'')')")).rejects.toMatchObject({
        code: 'UNSUPPORTED',
      });
      for (const sql of [
        "INSERT INTO t VALUES (20, 'no')",
        "EXPLAIN ANALYZE INSERT INTO t VALUES (21, 'no')",
        "SELECT nextval('s')",
        'CREATE TABLE nope (a INTEGER)',
        'CHECKPOINT',
      ])
        await expect(run(reader, sql), sql).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
      // A sequence advances outside any transaction, so SET VARIABLE would move it (review of #253).
      const sequence = async () =>
        (await run(session, "SELECT last_value FROM duckdb_sequences() WHERE sequence_name = 's'")).rows;
      const before = await sequence();
      for (const sql of [
        "SET VARIABLE x = nextval('s')",
        "SET VARIABLE y = setval('s', 100)",
        'SET VARIABLE z = "NEXTVAL"(\'s\')',
      ])
        await expect(run(reader, sql), sql).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
      expect(await sequence()).toEqual(before);
      expect((await run(reader, 'SELECT count(*) FROM t WHERE id >= 20')).rows).toEqual([[0]]);
      for (const sql of ['SELECT 1', 'EXPLAIN SELECT 1', "SET TimeZone = 'UTC'", 'BEGIN', 'COMMIT'])
        await expect(run(reader, sql), sql).resolves.toBeDefined();
    } finally {
      await reader.close();
    }
  });

  it('can only read a data file', async () => {
    const reader = await connectDuckdb(
      params({ file: join(FIXTURES, 'people.csv'), readOnly: true }),
      signal,
    );
    try {
      expect((await run(reader, 'SELECT count(*) FROM people')).rows).toEqual([[3]]);
      await expect(run(reader, 'CREATE TABLE x (a INTEGER)')).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    } finally {
      await reader.close();
    }
  });
});
