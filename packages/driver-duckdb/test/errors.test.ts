import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { suiteError } from '@suite/contracts';
import type { DuckDBConnection } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { duckdbError } from '../src/errors';
import { acquireInstance, type InstanceLease } from '../src/instances';
import { tempDir } from './support';

// WP 5.4 plan §2.7: DuckDB's errors (errors_as_json) as SuiteErrors, with positions and hints.

const signal = new AbortController().signal;
const dir = tempDir();
let lease: InstanceLease;
let connection: DuckDBConnection;
beforeAll(async () => {
  lease = await acquireInstance({ kind: 'memory' }, false, signal);
  connection = await lease.instance.connect();
  await connection.run('CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER)');
  await connection.run('CREATE INDEX t_a ON t (a)');
});
afterAll(async () => {
  connection.closeSync();
  await lease.release();
});

async function errorOf(sql: string) {
  try {
    await connection.run(sql);
  } catch (error) {
    return duckdbError(error, sql);
  }
  throw new Error(`expected ${sql} to fail`);
}

describe('duckdbError', () => {
  it('gives a syntax error its position', async () => {
    expect(await errorOf('SELEC 1')).toMatchObject({
      code: 'QUERY_ERROR',
      position: { offset: 0, line: 1, column: 1 },
    });
    expect(await errorOf('SELECT 1,\n  nope')).toMatchObject({
      code: 'QUERY_ERROR',
      position: { line: 2, column: 3 },
    });
  });

  it('maps catalog, binder, conversion and constraint errors to QUERY_ERROR', async () => {
    for (const sql of ['SELECT * FROM missing', 'SELECT nope FROM t', "SELECT 'x'::INTEGER"])
      expect((await errorOf(sql)).code, sql).toBe('QUERY_ERROR');
    await connection.run('INSERT INTO t VALUES (1, 1)');
    expect(await errorOf('INSERT INTO t VALUES (1, 2)')).toMatchObject({ code: 'QUERY_ERROR' });
  });

  it('hints why DuckDB refuses to change a table with an index', async () => {
    expect(await errorOf('ALTER TABLE t RENAME COLUMN a TO b')).toMatchObject({
      code: 'QUERY_ERROR',
      hint: expect.stringContaining('index') as string,
    });
  });

  it('hints why another file is out of reach', async () => {
    expect(await errorOf("SELECT * FROM read_csv('/etc/hosts')")).toMatchObject({
      code: 'QUERY_ERROR',
      hint: 'This connection reads only its own file. Open the other file as its own connection.',
    });
  });

  it('maps an interrupted statement to CANCELLED, or TIMEOUT when the timer interrupted it', async () => {
    const slow = connection.run(
      'SELECT count(*) FROM range(1000000000) a, range(100) b WHERE a.range % 7 = b.range',
    );
    setTimeout(() => connection.interrupt(), 100);
    const error = await slow.then(
      () => null,
      (e: unknown) => e,
    );
    expect(duckdbError(error, null)).toMatchObject({ code: 'CANCELLED' });
    expect(duckdbError(error, null, 'timeout')).toMatchObject({ code: 'TIMEOUT' });
  });

  it('passes a SuiteError through unchanged', () => {
    const original = suiteError('CANCELLED', 'stop');
    expect(duckdbError(original, null)).toBe(original);
  });
});

describe('a file another process holds', () => {
  it('says the database is locked', async () => {
    const path = join(dir, 'held.duckdb');
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { DuckDBInstance } = await import('@duckdb/node-api');
         await DuckDBInstance.create(${JSON.stringify(path)});
         console.log('held');
         setTimeout(() => {}, 20000);`,
      ],
      { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    try {
      await new Promise<void>((resolve) => holder.stdout.once('data', () => resolve()));
      const error = await acquireInstance({ kind: 'database', path, create: false }, false, signal).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toMatchObject({
        code: 'QUERY_ERROR',
        hint: 'The database is locked by another process.',
      });
    } finally {
      holder.kill();
    }
  });
});
