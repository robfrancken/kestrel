import { randomBytes } from 'node:crypto';

import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// WP 1.2 items 3, 5 and 6 against the Docker servers: streaming with backpressure, results, warnings as notices,
// database switching and transaction state.

const BIG_ROWS = 200_000;

function collect(extra: Partial<ExecuteOptions> = {}) {
  const out = { columns: [] as ColumnMeta[], rows: [] as CellValue[][], notices: [] as string[] };
  const options: ExecuteOptions = {
    signal: new AbortController().signal,
    batchSize: 1000,
    onColumns: (columns) => {
      out.columns = columns;
    },
    onRows: (rows) => {
      out.rows.push(...rows);
      return Promise.resolve();
    },
    onNotice: (message) => out.notices.push(message),
    ...extra,
  };
  return { out, options };
}

describe.each(SERVERS)('execute: $label', (server: TestServer) => {
  const database = `suite_exec_${randomBytes(3).toString('hex')}`;
  let session: MysqlSession;
  const run = async (sql: string) => {
    const { out, options } = collect();
    const result = await session.execute(sql, options);
    return { ...out, result };
  };

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE TABLE \`${database}\`.digits (d INT PRIMARY KEY)`,
      `INSERT INTO \`${database}\`.digits VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)`,
      `CREATE TABLE \`${database}\`.big (id INT PRIMARY KEY, payload VARCHAR(10) NOT NULL)`,
      `INSERT INTO \`${database}\`.big SELECT a.d + 10*b.d + 100*c.d + 1000*e.d + 10000*f.d + 100000*g.d, 'x'
         FROM \`${database}\`.digits a, \`${database}\`.digits b, \`${database}\`.digits c, \`${database}\`.digits e,
              \`${database}\`.digits f, \`${database}\`.digits g WHERE g.d < 2`,
      `CREATE TABLE \`${database}\`.ai (id INT AUTO_INCREMENT PRIMARY KEY, v VARCHAR(10))`,
    ]);
    session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
  });
  afterAll(async () => {
    await session?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it(`streams ${BIG_ROWS} rows in batches, waiting for a slow onRows, with bounded memory`, async () => {
    let columnCalls = 0;
    let total = 0;
    let largest = 0;
    let busy = false;
    let overlapping = 0;
    let rowsBeforeColumns = false;
    const before = process.memoryUsage().rss;
    let peak = before;
    // The server pads each row to 1 KB: 200 MB in all, far more than the bound if rows piled up in memory.
    const result = await session.execute("SELECT id, REPEAT('x', 1000) AS payload FROM big", {
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => {
        columnCalls++;
      },
      async onRows(rows) {
        if (columnCalls === 0) rowsBeforeColumns = true;
        if (busy) overlapping++;
        busy = true;
        total += rows.length;
        largest = Math.max(largest, rows.length);
        await new Promise((resolve) => setTimeout(resolve, 2));
        peak = Math.max(peak, process.memoryUsage().rss);
        busy = false;
      },
    });
    expect(result).toEqual({ returnedRows: true, rowsAffected: null, command: 'SELECT', lastInsertId: null });
    expect(columnCalls).toBe(1);
    expect(rowsBeforeColumns).toBe(false);
    expect(overlapping).toBe(0);
    expect(largest).toBeLessThanOrEqual(1000);
    expect(total).toBe(BIG_ROWS);
    expect(peak - before).toBeLessThan(100 * 1024 * 1024);
  });

  it('reports columns with their source', async () => {
    const { columns, rows } = await run('SELECT id AS ident, payload, 1 + 1 AS two FROM big WHERE id = 7');
    expect(columns.map((c) => [c.name, c.kind, c.source?.table ?? null, c.source?.column ?? null])).toEqual([
      ['ident', 'number', 'big', 'id'],
      ['payload', 'text', 'big', 'payload'],
      ['two', expect.any(String) as string, null, null],
    ]);
    expect(columns[0]?.source?.database).toBe(database);
    expect(rows).toEqual([[7, 'x', 2]]);
  });

  it('calls onColumns for a SELECT that returns no rows', async () => {
    const { columns, rows, result } = await run('SELECT id FROM big WHERE id < 0');
    expect(columns.map((c) => c.name)).toEqual(['id']);
    expect(rows).toEqual([]);
    expect(result.returnedRows).toBe(true);
  });

  it('reports rowsAffected, lastInsertId and command', async () => {
    let r = await run("INSERT INTO ai (v) VALUES ('a'), ('b')");
    expect(r.result).toEqual({ returnedRows: false, rowsAffected: 2, command: 'INSERT', lastInsertId: '1' });
    expect(r.columns).toEqual([]);
    r = await run("UPDATE ai SET v = 'c' WHERE id = 2");
    expect(r.result).toMatchObject({ rowsAffected: 1, command: 'UPDATE', lastInsertId: null });
    r = await run('CREATE TABLE extra (a INT)');
    expect(r.result).toMatchObject({ returnedRows: false, command: 'CREATE TABLE' });
  });

  it('delivers warnings from a result set as notices', async () => {
    const { notices, rows } = await run('SELECT 1/0 AS x');
    expect(rows).toEqual([[null]]);
    expect(notices).toEqual(['Division by 0']);
  });

  it('delivers notes from a statement without rows as notices', async () => {
    const { notices } = await run('DROP TABLE IF EXISTS suite_no_such_table');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/Unknown table/);
  });

  it('sends no notices when there are no warnings', async () => {
    expect((await run('SELECT 1')).notices).toEqual([]);
  });

  it('switches databases with useDatabase and USE', async () => {
    await session.useDatabase('mysql');
    expect(await session.currentDatabase()).toBe('mysql');
    await run(`USE \`${database}\``);
    expect(await session.currentDatabase()).toBe(database);
  });

  it('tracks transaction state through START TRANSACTION, COMMIT, BEGIN and ROLLBACK', async () => {
    expect(session.transactionState()).toBe('idle');
    await run('START TRANSACTION');
    expect(session.transactionState()).toBe('active');
    await run("INSERT INTO ai (v) VALUES ('t')");
    expect(session.transactionState()).toBe('active');
    await run('SELECT COUNT(*) FROM ai');
    expect(session.transactionState()).toBe('active');
    await run('COMMIT');
    expect(session.transactionState()).toBe('idle');
    await run('BEGIN');
    expect(session.transactionState()).toBe('active');
    await run('ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });

  it('keeps a transaction active after an error inside it', async () => {
    await run('BEGIN');
    await run('SELEC 1').catch(() => undefined);
    expect(session.transactionState()).toBe('active');
    await run('ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });

  it('tracks implicit transactions with autocommit off', async () => {
    await run('SET autocommit = 0');
    await run("INSERT INTO ai (v) VALUES ('u')");
    expect(session.transactionState()).toBe('active');
    await run('COMMIT');
    expect(session.transactionState()).toBe('idle');
    await run('SET autocommit = 1');
  });
});
