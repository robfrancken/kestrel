import { randomBytes } from 'node:crypto';

import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// WP 1.2 item 8 against the Docker servers: the codes, engine extras and syntax-error positions real servers give.

const options = (): ExecuteOptions => ({
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

describe.each(SERVERS)('errors: $label', (server: TestServer) => {
  const database = `suite_err_${randomBytes(3).toString('hex')}`;
  let session: MysqlSession;
  let readOnly: MysqlSession;
  const fail = (s: MysqlSession, sql: string) => s.execute(sql, options()).catch((e: unknown) => e);

  beforeAll(async () => {
    await asRoot(server, [`CREATE DATABASE \`${database}\``, `CREATE TABLE \`${database}\`.t (i INT)`]);
    const signal = new AbortController().signal;
    session = await connectMysql(params(server, { database }), signal, server.flavor);
    readOnly = await connectMysql(params(server, { database, readOnly: true }), signal, server.flavor);
  });
  afterAll(async () => {
    await session?.close();
    await readOnly?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it('maps a syntax error to QUERY_ERROR with the position of the bad token', async () => {
    const sql = 'SELECT 1,\n  2 FROMM t\n WHERE';
    expect(await fail(session, sql)).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1064',
      detail: 'SQLSTATE 42000',
      position: { offset: sql.indexOf('t\n WHERE'), line: 2, column: 11 },
    });
  });

  it('positions a syntax error at the end of an unfinished statement', async () => {
    expect(await fail(session, 'SELECT 1 +')).toMatchObject({
      position: { offset: 10, line: 1, column: 11 },
    });
  });

  it('maps an unknown table to QUERY_ERROR with the error number and SQLSTATE', async () => {
    expect(await fail(session, 'SELECT * FROM suite_no_such_table')).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1146',
      detail: 'SQLSTATE 42S02',
    });
  });

  it('rejects INSERT in a read-only session with READ_ONLY_VIOLATION', async () => {
    expect(await fail(readOnly, 'INSERT INTO t VALUES (1)')).toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      engineCode: '1792',
    });
  });

  it('maps USE of a missing database to DATABASE_NOT_FOUND', async () => {
    await expect(session.useDatabase(`${database}_missing`)).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
  });
});
