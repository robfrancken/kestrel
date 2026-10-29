import { randomBytes } from 'node:crypto';

import type { CellValue } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { mysqlDescriptor } from '../src/descriptor';
import { asRoot, MARIADB_SERVERS, MYSQL_SERVERS, params, type TestServer } from './servers';

// WP 1.2 acceptance criterion 9: MySQL has no RETURNING, so the core runs the INSERT from rowChanges, takes
// lastInsertId, and re-selects the new row by its key with the dialect's own SELECT. This test does exactly that.
// MariaDB's RETURNING answers rows and no count, so the driver counts them: an agent's write is capped by it (#448).

describe.each(MYSQL_SERVERS)('insert without RETURNING: $label', (server: TestServer) => {
  const database = `suite_ret_${randomBytes(3).toString('hex')}`;
  let session: MysqlSession;

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE TABLE \`${database}\`.people (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL,
         created DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), score INT DEFAULT 10)`,
      `ALTER TABLE \`${database}\`.people AUTO_INCREMENT = 9007199254740993`,
    ]);
    session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
  });
  afterAll(async () => {
    await session?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it('inserts through rowChanges, gets lastInsertId, and re-selects the row by key', async () => {
    const dialect = mysqlDescriptor.createDialect(session.server);
    expect(mysqlDescriptor.capabilitiesFor(session.server).returning).toBe('none');
    const ref = { connectionId: '', database, schema: null, name: 'people', kind: 'table' as const };
    const structure = await session.introspector.table(ref);
    const [insert] = await dialect.rowChanges({
      ref,
      structure,
      keyColumns: structure.primaryKey ?? [],
      changes: [{ op: 'insert', values: { name: "o'brien" } }],
      returning: true,
    });
    expect(insert).not.toMatch(/RETURNING/);

    const rows: CellValue[][] = [];
    const options: ExecuteOptions = {
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: (batch) => {
        rows.push(...batch);
        return Promise.resolve();
      },
    };
    const result = await session.execute(insert ?? '', options);
    expect(result).toMatchObject({ returnedRows: false, rowsAffected: 1, command: 'INSERT' });
    // Above 2^53: lastInsertId must stay exact text.
    expect(result.lastInsertId).toBe('9007199254740993');

    const key = structure.columns.find((c) => c.autoIncrement);
    expect(key?.name).toBe('id');
    const reselect = await dialect.select({
      ref,
      columns: null,
      filters: {
        type: 'group',
        id: 'key',
        enabled: true,
        op: 'and',
        items: [
          {
            type: 'condition',
            id: 'id',
            enabled: true,
            column: 'id',
            operator: 'eq',
            value: { $t: 'bigint', v: result.lastInsertId ?? '' },
          },
        ],
      },
      sort: [],
      limit: 1,
      offset: 0,
    });
    await session.execute(reselect, options);
    expect(rows).toHaveLength(1);
    const [id, name, created, score] = rows[0] ?? [];
    expect(id).toEqual({ $t: 'bigint', v: '9007199254740993' });
    expect(name).toBe("o'brien");
    expect(created).toMatchObject({ $t: 'timestamp' });
    expect(score).toBe(10);
  });
});

describe.each(MARIADB_SERVERS)('a write with RETURNING: $label', (server: TestServer) => {
  const database = `suite_ret_${randomBytes(3).toString('hex')}`;
  let session: MysqlSession;

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE TABLE \`${database}\`.people (id INT PRIMARY KEY, name VARCHAR(50) NOT NULL)`,
    ]);
    session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
  });
  afterAll(async () => {
    await session?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it('counts the rows it answers as the rows it changed', async () => {
    const options: ExecuteOptions = {
      signal: new AbortController().signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    };
    const inserted = await session.execute(
      "INSERT INTO people VALUES (1, 'a'), (2, 'b'), (3, 'c') RETURNING id",
      options,
    );
    expect(inserted).toMatchObject({ returnedRows: true, rowsAffected: 3, command: 'INSERT' });
    const deleted = await session.execute('DELETE FROM people WHERE id > 1 RETURNING id, name', options);
    expect(deleted).toMatchObject({ returnedRows: true, rowsAffected: 2, command: 'DELETE' });
  });
});
