import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { DriverSession, ExecuteResult } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { libsqlDescriptor } from '../src';
import { LibsqlSession, type HranaStream } from '../src/session';
import { createFakeSqld, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// Sessions over Hrana streams (plan §2.5–§2.7, §2.11), against the fake libSQL server.

let fake: FakeSqld;
const sessions: DriverSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  fake.close();
});

async function open(overrides: Parameters<typeof params>[1] = {}, token: string | null = TOKEN) {
  fake = createFakeSqld({ token });
  const session = await libsqlDescriptor.connect(params(fake, overrides), signal());
  sessions.push(session);
  return session;
}

interface Ran {
  columns: ColumnMeta[];
  rows: CellValue[][];
  result: ExecuteResult;
  batches: number;
}

async function run(
  session: DriverSession,
  sql: string,
  batchSize = 1000,
  values?: CellValue[],
): Promise<Ran> {
  const out: Ran = { columns: [], rows: [], result: null as unknown as ExecuteResult, batches: 0 };
  let busy = false;
  out.result = await session.execute(sql, {
    signal: signal(),
    batchSize,
    ...(values ? { params: values } : {}),
    onColumns: (columns) => void (out.columns = columns),
    async onRows(rows) {
      expect(busy).toBe(false);
      busy = true;
      out.batches++;
      out.rows.push(...rows);
      await new Promise((resolve) => setTimeout(resolve, 0));
      busy = false;
    },
  });
  return out;
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );

describe('connect', () => {
  it('signs in with the token and reports libSQL’s SQLite version', async () => {
    const session = await open();
    expect(session.server).toMatchObject({ flavor: 'libsql' });
    expect(session.server.version).toMatch(/^libSQL \d+\.\d+\.\d+$/);
    expect(session.server.versionNumber).toBeGreaterThan(3_035_000);
    expect(
      fake.requests
        .filter((r) => r.method === 'POST')
        .every((r) => r.headers['authorization'] === `Bearer ${TOKEN}`),
    ).toBe(true);
  });

  it('maps a wrong token to AUTH_FAILED and an unknown namespace to DATABASE_NOT_FOUND', async () => {
    fake = createFakeSqld({ token: TOKEN });
    expect(
      await failure(libsqlDescriptor.connect(params(fake, { password: 'wrong' }), signal())),
    ).toMatchObject({
      code: 'AUTH_FAILED',
    });
    expect(
      await failure(libsqlDescriptor.connect(params(fake, { database: 'nope' }), signal())),
    ).toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });

  it('refuses to connect without ConnectParams.fetch', async () => {
    fake = createFakeSqld();
    const without = params(fake);
    delete without.fetch;
    expect(await failure(libsqlDescriptor.connect(without, signal()))).toMatchObject({ code: 'INTERNAL' });
  });

  it('sends the namespace with every request', async () => {
    fake = createFakeSqld({ token: TOKEN });
    fake.createNamespace('tenant_1');
    const session = await libsqlDescriptor.connect(params(fake, { database: 'tenant_1' }), signal());
    sessions.push(session);
    await run(session, 'SELECT 1');
    expect(
      fake.requests.filter((r) => r.method === 'POST').every((r) => r.headers['x-namespace'] === 'tenant_1'),
    ).toBe(true);
  });
});

describe('execute', () => {
  it('reports writes, DDL and reads as SQLite does', async () => {
    const session = await open();
    expect((await run(session, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)')).result).toEqual({
      returnedRows: false,
      rowsAffected: null,
      command: 'CREATE TABLE',
      lastInsertId: null,
    });
    expect((await run(session, "INSERT INTO t (name) VALUES ('a'), ('b')")).result).toEqual({
      returnedRows: false,
      rowsAffected: 2,
      command: 'INSERT',
      lastInsertId: '2',
    });
    const read = await run(session, 'SELECT id, name FROM t ORDER BY id');
    expect(read.result).toMatchObject({ returnedRows: true, command: 'SELECT' });
    expect(read.columns.map((c) => [c.name, c.typeName, c.kind, c.source])).toEqual([
      ['id', 'INTEGER', 'number', null],
      ['name', 'TEXT', 'text', null],
    ]);
    expect(read.rows).toEqual([
      [1, 'a'],
      [2, 'b'],
    ]);
  });

  it('hands rows on in batches, awaiting each', async () => {
    const session = await open();
    const { rows, batches } = await run(
      session,
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 2500) SELECT x FROM n',
      1000,
    );
    expect(rows).toHaveLength(2500);
    expect(batches).toBe(3);
  });

  it('runs one statement at a time', async () => {
    const session = await open();
    await run(session, 'CREATE TABLE t (a)');
    expect(await failure(run(session, 'SELECT 1; DROP TABLE t'))).toMatchObject({ code: 'QUERY_ERROR' });
    expect((await run(session, 'SELECT count(*) FROM t')).rows).toEqual([[0]]);
  });

  it('keeps values faithful', async () => {
    const session = await open();
    await run(
      session,
      'CREATE TABLE v (i INTEGER, r REAL, t TEXT, b BLOB, d DATE, j JSON, flag BOOLEAN, e F32_BLOB(3))',
    );
    await run(
      session,
      "INSERT INTO v VALUES (9223372036854775807, 1.5, 'x', x'aa00', '2026-10-23', '{\"a\":1}', 1, x'0000803f0000004000004040')",
    );
    const { rows, columns } = await run(session, 'SELECT * FROM v');
    expect(rows[0]).toEqual([
      { $t: 'bigint', v: '9223372036854775807' },
      1.5,
      'x',
      { $t: 'bytes', base64: 'qgA=' },
      { $t: 'date', v: '2026-10-23' },
      { $t: 'json', v: '{"a":1}' },
      true,
      { $t: 'bytes', base64: 'AACAPwAAAEAAAEBA' },
    ]);
    expect(columns.find((c) => c.name === 'e')).toMatchObject({ typeName: 'F32_BLOB(3)', kind: 'binary' });
  });

  it('binds parameters as SQLite does', async () => {
    const session = await open();
    const { rows } = await run(session, 'SELECT ?, ?, ?, typeof(?), ?', 100, [
      null,
      'text',
      { $t: 'bigint', v: '9223372036854775807' },
      42,
      { $t: 'bytes', base64: 'qgA=' },
    ]);
    expect(rows[0]).toEqual([
      null,
      'text',
      { $t: 'bigint', v: '9223372036854775807' },
      'integer',
      { $t: 'bytes', base64: 'qgA=' },
    ]);
  });
});

describe('transactions (protocol 2: by keyword)', () => {
  it('tracks BEGIN, SAVEPOINT, ROLLBACK TO, COMMIT and ROLLBACK on one server connection', async () => {
    const session = await open();
    await run(session, 'CREATE TABLE t (a)');
    expect(session.transactionState()).toBe('idle');
    await run(session, 'BEGIN');
    expect(session.transactionState()).toBe('active');
    await run(session, 'INSERT INTO t VALUES (1)');
    await run(session, 'SAVEPOINT s');
    await run(session, 'ROLLBACK TO s');
    expect(session.transactionState()).toBe('active');
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
    expect((await run(session, 'SELECT count(*) FROM t')).rows).toEqual([[0]]);
  });

  it('stays active after an error inside a transaction, and ROLLBACK ends it', async () => {
    const session = await open();
    await run(session, 'BEGIN');
    expect(await failure(run(session, 'SELEC 1'))).toMatchObject({ code: 'QUERY_ERROR' });
    expect(session.transactionState()).toBe('active');
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });
});

describe('transactions (protocol 3: from the server)', () => {
  it('asks the server with get_autocommit, in the same pipeline as the statement', async () => {
    const queued: string[] = [];
    const stream: HranaStream = {
      closed: false,
      query: (stmt) => {
        queued.push('query');
        void stmt;
        return Promise.resolve({
          columnNames: [],
          columnDecltypes: [],
          rows: [],
          affectedRowCount: 0,
          lastInsertRowid: undefined,
        });
      },
      getAutocommit: () => {
        queued.push('autocommit');
        return Promise.resolve(false);
      },
      close: () => undefined,
    };
    const session = new LibsqlSession({
      openStream: () => stream,
      protocol: 3,
      server: { version: 'libSQL 3.45.1', versionNumber: 3_045_001, flavor: 'libsql' },
      readOnly: false,
      statementTimeoutMs: null,
      token: null,
      close: () => undefined,
    });
    sessions.push(session);
    fake = createFakeSqld();
    // A statement no keyword rule would call a transaction: the server's answer decides.
    await run(session, 'INSERT INTO t VALUES (1)');
    expect(queued).toEqual(['query', 'autocommit']);
    expect(session.transactionState()).toBe('active');
  });
});

describe('a read-only session', () => {
  it('refuses writes before sending them, and runs reads and transactions', async () => {
    const session = await open({ readOnly: true });
    const sentBefore = fake.requests.length;
    for (const sql of ['INSERT INTO t VALUES (1)', 'PRAGMA user_version = 5', 'CREATE TABLE x (a)']) {
      expect(await failure(run(session, sql))).toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    }
    expect(fake.requests.length).toBe(sentBefore);
    expect((await run(session, 'SELECT 1')).rows).toEqual([[1]]);
    await run(session, 'EXPLAIN QUERY PLAN SELECT 1');
    await run(session, 'BEGIN');
    await run(session, 'COMMIT');
  });
});

describe('the token', () => {
  it('appears in no error and no URL, only in the Authorization header', async () => {
    fake = createFakeSqld({ token: TOKEN });
    const errors: unknown[] = [];
    errors.push(await failure(libsqlDescriptor.connect(params(fake, { password: 'wrong' }), signal())));
    const session = await libsqlDescriptor.connect(params(fake), signal());
    sessions.push(session);
    // The server's message names the table, so it carries the token: the driver must scrub it.
    errors.push(await failure(run(session, `SELECT 1 FROM "${TOKEN}"`)));
    await run(session, 'BEGIN');
    fake.expireStreams();
    errors.push(await failure(run(session, 'SELECT 1')));
    for (const error of errors) {
      expect(error).not.toBeNull();
      const text = `${JSON.stringify(error)} ${String((error as Error).message)}`;
      expect(text).not.toContain(TOKEN);
    }
    expect(fake.requests.some((r) => r.url.includes(TOKEN) || r.body.includes(`Bearer ${TOKEN}`))).toBe(
      false,
    );
  });
});
