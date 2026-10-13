import { randomBytes } from 'node:crypto';

import type { CellValue } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// Spec 02 §2.5 (timestamps "as the session returns it; the app never shifts it") on MySQL and MariaDB. DATETIME
// is stored and returned as written, so every session reads the same text. TIMESTAMP is stored in UTC and the
// server returns it in the session's time_zone, so a session at +13:00 (MariaDB's largest offset) reads it 13 hours
// later. The driver passes both on exactly as the server sends them. This replaces the conformance suite's
// time-zone test, which expects TIMESTAMP to be unshifted too.

async function read(session: MysqlSession, sql: string): Promise<CellValue[]> {
  const rows: CellValue[][] = [];
  const options: ExecuteOptions = {
    signal: new AbortController().signal,
    batchSize: 10,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  };
  await session.execute(sql, options);
  return rows[0] ?? [];
}

describe.each(SERVERS)('time zones: $label', (server: TestServer) => {
  const database = `suite_tz_${randomBytes(3).toString('hex')}`;
  let utc: MysqlSession;
  let tonga: MysqlSession;

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE TABLE \`${database}\`.t (dt DATETIME(6), ts TIMESTAMP(6) NULL)`,
    ]);
    const signal = new AbortController().signal;
    utc = await connectMysql(params(server, { database }), signal, server.flavor);
    tonga = await connectMysql(params(server, { database }), signal, server.flavor);
    await read(utc, "SET time_zone = '+00:00'");
    await read(tonga, "SET time_zone = '+13:00'");
    await read(utc, "INSERT INTO t VALUES ('2026-09-30 13:45:00.123456', '2026-09-30 13:45:00.123456')");
  });
  afterAll(async () => {
    await utc?.close();
    await tonga?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it('reads DATETIME unshifted in every session', async () => {
    const expected = { $t: 'timestamp', v: '2026-09-30 13:45:00.123456', tz: false };
    expect((await read(utc, 'SELECT dt FROM t'))[0]).toEqual(expected);
    expect((await read(tonga, 'SELECT dt FROM t'))[0]).toEqual(expected);
  });

  it("reads TIMESTAMP in each session's time zone, exactly as the server converts it", async () => {
    expect((await read(utc, 'SELECT ts FROM t'))[0]).toEqual({
      $t: 'timestamp',
      v: '2026-09-30 13:45:00.123456',
      tz: false,
    });
    expect((await read(tonga, 'SELECT ts FROM t'))[0]).toEqual({
      $t: 'timestamp',
      v: '2026-10-01 02:45:00.123456',
      tz: false,
    });
  });
});
