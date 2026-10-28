import { EventEmitter } from 'node:events';

import type { CellValue } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import type { Connection } from 'mysql2';
import { describe, expect, it } from 'vitest';

import { binaryTypeCast } from '../src/binary-values';
import { PREPARED_UNSUPPORTED_HINT } from '../src/errors';
import { executeStatement } from '../src/execute';
import { MysqlSession } from '../src/session';

// The bound path of `execute` (WP 5.13, PARAM-2) against a stubbed mysql2 connection: a statement with values runs
// as a prepared statement and is released after it ends or fails; one without values keeps the text protocol. The
// Docker servers cover the same in params.integration.test.ts. Also what a write counts when MariaDB's RETURNING
// answers rows rather than a count (#448).

/** A column definition packet as mysql2 hands it over: an INT and a utf8mb4 VARCHAR. */
const FIELDS = [
  {
    name: 'id',
    columnType: 3,
    characterSet: 63,
    flags: 0,
    columnLength: 11,
    decimals: 0,
    encoding: 'binary',
  },
  {
    name: 'name',
    columnType: 253,
    characterSet: 255,
    flags: 0,
    columnLength: 200,
    decimals: 0,
    encoding: 'utf8',
  },
].map((f) => ({ ...f, table: 't', orgTable: 't', orgName: f.name, schema: 'db' }));

type Script = (command: EventEmitter) => void;

/** Rows as mysql2 emits them after `binaryTypeCast`: an INT as a number, a VARCHAR as its bytes. */
const returnsRow: Script = (command) => {
  command.emit('fields', FIELDS, 0);
  command.emit('result', [7, Buffer.from('Ada')], 0);
  command.emit('end');
};

function fakeConnection(script: Script) {
  const calls = { query: [] as unknown[], execute: [] as unknown[][], unprepare: [] as unknown[] };
  const run = () => {
    const command = new EventEmitter();
    setImmediate(() => script(command));
    return command;
  };
  const connection = Object.assign(new EventEmitter(), {
    handlePacket: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    query: (options: unknown) => {
      calls.query.push(options);
      return run();
    },
    execute: (options: unknown, values: unknown) => {
      calls.execute.push([options, values]);
      return run();
    },
    unprepare: (options: unknown) => {
      calls.unprepare.push(options);
    },
  });
  return { session: new MysqlSession(connection as unknown as Connection, 'mysql'), calls };
}

function collect(params?: CellValue[]) {
  const rows: CellValue[][] = [];
  const options: ExecuteOptions = {
    signal: new AbortController().signal,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
    ...(params ? { params } : {}),
  };
  return { rows, options };
}

const SQL = 'SELECT id, name FROM t WHERE id = ? AND name <> ?';

describe('executeStatement with bound values', () => {
  it('runs a prepared statement with the binary typeCast, then releases it', async () => {
    const { session, calls } = fakeConnection(returnsRow);
    const { rows, options } = collect([7, "x'; --"]);
    const result = await executeStatement(session, SQL, options);
    expect(calls.query).toEqual([]);
    expect(calls.execute).toEqual([
      [{ sql: SQL, rowsAsArray: true, typeCast: binaryTypeCast }, [7n, "x'; --"]],
    ]);
    expect(rows).toEqual([[7, 'Ada']]);
    expect(result.returnedRows).toBe(true);
    // mysql2 caches a prepared statement under its sql and row options; unprepare must name the same ones.
    expect(calls.unprepare).toEqual([{ sql: SQL, rowsAsArray: true }]);
  });

  it('releases the statement after an error, and gives 1295 its hint', async () => {
    const { session, calls } = fakeConnection((command) => {
      const error = Object.assign(
        new Error('This command is not supported in the prepared statement protocol yet'),
        {
          errno: 1295,
          sqlState: 'HY000',
        },
      );
      command.emit('error', error);
      command.emit('end');
    });
    const { options } = collect([1]);
    await expect(executeStatement(session, 'LOCK TABLES t READ', options)).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      hint: PREPARED_UNSUPPORTED_HINT,
    });
    expect(calls.unprepare).toEqual([{ sql: 'LOCK TABLES t READ', rowsAsArray: true }]);
    expect(session.isRunning()).toBe(false);
  });

  it('keeps the text protocol for a statement without values', async () => {
    const { session, calls } = fakeConnection((command) => {
      command.emit('fields', FIELDS, 0);
      command.emit('result', [Buffer.from('7'), Buffer.from('Ada')], 0);
      command.emit('end');
    });
    const { rows, options } = collect();
    await executeStatement(session, 'SELECT id, name FROM t', options);
    expect(calls.query).toEqual([{ sql: 'SELECT id, name FROM t', rowsAsArray: true }]);
    expect(calls.execute).toEqual([]);
    expect(calls.unprepare).toEqual([]);
    expect(rows).toEqual([[7, 'Ada']]);
  });

  it('refuses an unbindable value before sending anything', async () => {
    const { session, calls } = fakeConnection(returnsRow);
    const { options } = collect([{ $t: 'array', v: [1] }]);
    await expect(executeStatement(session, SQL, options)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unbindableValue' },
    });
    expect(calls).toEqual({ query: [], execute: [], unprepare: [] });
  });
});

describe('rowsAffected', () => {
  it('counts the rows a write with RETURNING answers, as MariaDB sends no count with them (#448)', async () => {
    const { session } = fakeConnection((command) => {
      command.emit('fields', FIELDS, 0);
      command.emit('result', [Buffer.from('7'), Buffer.from('Ada')], 0);
      command.emit('result', [Buffer.from('8'), Buffer.from('Bo')], 0);
      command.emit('end');
    });
    const { rows, options } = collect();
    const result = await executeStatement(session, 'DELETE FROM t WHERE id > 6 RETURNING id, name', options);
    expect(rows).toHaveLength(2);
    expect(result).toMatchObject({ returnedRows: true, rowsAffected: 2, command: 'DELETE' });
  });

  it('keeps no count for a read', async () => {
    const { session } = fakeConnection(returnsRow);
    const { options } = collect([7, 'x']);
    expect((await executeStatement(session, SQL, options)).rowsAffected).toBeNull();
  });
});
