import { randomBytes } from 'node:crypto';

import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { mariadbDescriptor, mysqlDescriptor } from '../src/descriptor';
import { PREPARED_UNSUPPORTED_HINT } from '../src/errors';
import { createMysqlFixture } from './conformance.fixture';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// Bound parameters (WP 5.13, PARAM-2) against the Docker servers: statements with values run as prepared statements,
// their binary-protocol rows map exactly as the text protocol's do, and every prepared statement is released.

describe.each(SERVERS)('bound parameters: $label', (server: TestServer) => {
  const database = `suite_params_${randomBytes(3).toString('hex')}`;
  const descriptor = server.flavor === 'mariadb' ? mariadbDescriptor : mysqlDescriptor;
  const fixture = createMysqlFixture(server.flavor);
  const opened: DriverSession[] = [];
  let session: MysqlSession;

  const connect = async (): Promise<MysqlSession> => {
    const s = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
    opened.push(s);
    return s;
  };
  const run = async (sql: string, values?: CellValue[], on: DriverSession = session) => {
    const out = { columns: [] as ColumnMeta[], rows: [] as CellValue[][] };
    const options: ExecuteOptions = {
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: (columns) => (out.columns = columns),
      onRows: (rows) => Promise.resolve(void out.rows.push(...rows)),
      ...(values ? { params: values } : {}),
    };
    const result = await on.execute(sql, options);
    return { ...out, result };
  };
  const statementCounts = async () => {
    const { rows } = await run(
      "SHOW SESSION STATUS WHERE Variable_name IN ('Com_stmt_prepare', 'Com_stmt_close')",
    );
    const count = (name: string) => Number(rows.find((row) => row[0] === name)?.[1]);
    return { prepared: count('Com_stmt_prepare'), closed: count('Com_stmt_close') };
  };

  beforeAll(async () => {
    await asRoot(server, [`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`]);
    session = await connect();
    for (const sql of [
      ...fixture.setupSql.filter((sql) => sql.startsWith('CREATE TABLE suite_types')),
      ...fixture.typeSamples.map((sample) => sample.insertSql),
      // The binary protocol's quirks: FLOAT digits, fixed scales, zero fractions, YEAR, a latin1 string and BIT.
      `CREATE TABLE quirks (id INT PRIMARY KEY, f FLOAT, f4 FLOAT(7,4), d4 DOUBLE(10,4), dt3 DATETIME(3),
         ts2 TIMESTAMP(2) NULL, t3 TIME(3), y YEAR, latin VARCHAR(10) CHARACTER SET latin1, b BIT(3))`,
      `INSERT INTO quirks VALUES (1, 1.2345678, 3.1416, 1.5, '2026-01-02 03:04:05.000', '2026-01-02 03:04:05.10',
         '12:34:56.100', 0, 'é', b'101'), (2, 123456789, NULL, NULL, '2026-01-02 03:04:05.007', NULL, '-00:00:01.5',
         2026, NULL, NULL)`,
      'CREATE TABLE dup (id INT PRIMARY KEY)',
    ])
      await run(sql);
  });
  afterAll(async () => {
    await Promise.all(opened.splice(0).map((s) => s.close().catch(() => undefined)));
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it.each(['suite_types', 'quirks'])(
    'a bound SELECT returns what the unbound one does, for every type sample (%s)',
    async (table) => {
      const unbound = await run(`SELECT * FROM ${table} WHERE id > 0 ORDER BY id`);
      const bound = await run(`SELECT * FROM ${table} WHERE id > ? ORDER BY id`, [0]);
      expect(unbound.rows.length).toBeGreaterThan(0);
      expect(bound.columns).toEqual(unbound.columns);
      expect(bound.rows).toEqual(unbound.rows);
    },
  );

  it('LIMIT ? takes an integer', async () => {
    const { rows } = await run('SELECT id FROM quirks ORDER BY id LIMIT ?', [1]);
    expect(rows).toEqual([[1]]);
  });

  it('a quote, a semicolon and -- stay one value', async () => {
    const value = "x'); DROP TABLE dup; --";
    const { rows } = await run('SELECT ? AS v, (SELECT COUNT(*) FROM dup) AS n', [value]);
    expect(rows).toEqual([[value, 0]]);
  });

  it('leaves no prepared statement behind', async () => {
    const before = await statementCounts();
    for (let i = 0; i < 20; i++) await run('SELECT id FROM quirks WHERE id = ?', [1]);
    await run('INSERT INTO dup (id) VALUES (?)', [1]);
    await expect(run('INSERT INTO dup (id) VALUES (?)', [1])).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    const after = await statementCounts();
    expect(after.prepared - before.prepared).toBe(22);
    expect(after.closed - before.closed).toBe(22);
  });

  it('an unpreparable statement says so', async () => {
    await expect(run("PREPARE s FROM 'SELECT 1'", [1])).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1295',
      hint: PREPARED_UNSUPPORTED_HINT,
    });
    expect(await run('SELECT 1')).toMatchObject({ rows: [[1]] });
  });

  it('cancel stops a bound statement', async () => {
    const target = await connect();
    const running = run('SELECT SLEEP(?)', [30], target).then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    await descriptor.cancel(target, () => connect());
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(await run('SELECT 1', undefined, target)).toMatchObject({ rows: [[1]] });
  });
});
