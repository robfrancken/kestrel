import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { quoteIdentifier, stringLiteral } from '../src/dialect/quote';
import { acquireInstance } from '../src/instances';
import { DATA_READERS, type DataReader } from '../src/target';
import { FIXTURES, tempDir, writeParquet } from './support';

// WP 5.4 plan §2.4 (DUCK-2): a data file opens as one view, named after the file, in an in-memory database.

const signal = new AbortController().signal;
const dir = tempDir();

async function rows(path: string, reader: DataReader, sql: (view: string) => string) {
  const lease = await acquireInstance({ kind: 'data', path, reader }, false, signal);
  const connection = await lease.instance.connect();
  try {
    const views = await connection.runAndReadAll(
      "SELECT view_name FROM duckdb_views() WHERE NOT internal AND schema_name = 'main'",
    );
    const view = String(views.getRows()[0]?.[0]);
    return { views: views.getRowsJson(), rows: (await connection.runAndReadAll(sql(view))).getRowsJson() };
  } finally {
    connection.closeSync();
    await lease.release();
  }
}

describe('quote', () => {
  it('quotes names and strings', () => {
    expect(quoteIdentifier('a"b')).toBe('"a""b"');
    expect(stringLiteral("O'Brien")).toBe("'O''Brien'");
  });
});

describe('data files', () => {
  it.each(['people.csv', 'people.tsv', 'people.json', 'people.ndjson'])(
    'opens %s as one view',
    async (name) => {
      const path = join(dir, name);
      copyFileSync(join(FIXTURES, name), path);
      const reader = DATA_READERS[name.split('.').pop() ?? ''] as DataReader;
      const result = await rows(
        path,
        reader,
        (view) => `SELECT name FROM ${quoteIdentifier(view)} ORDER BY id`,
      );
      expect(result.views).toEqual([['people']]);
      expect(result.rows).toEqual([['Ann'], ['Bob'], ['Cleo']]);
    },
  );

  it('opens a Parquet file whose name has a quote, spaces and non-ASCII', async () => {
    const path = join(dir, "O'Brien orders 2026 café.parquet");
    await writeParquet(path, 'SELECT i AS id, i * 2 AS total FROM range(5) t(i)');
    const result = await rows(
      path,
      'read_parquet',
      (view) => `SELECT sum(total) FROM ${quoteIdentifier(view)}`,
    );
    expect(result.views).toEqual([["O'Brien orders 2026 café"]]);
    expect(result.rows).toEqual([['20']]);
  });

  it('refuses a file that is not what its extension says', async () => {
    const path = join(dir, 'broken.parquet');
    writeFileSync(path, 'not parquet');
    await expect(
      acquireInstance({ kind: 'data', path, reader: 'read_parquet' }, false, signal),
    ).rejects.toThrow();
    const ok = await acquireInstance({ kind: 'memory' }, false, signal);
    await ok.release();
  });

  it('shares the in-memory database between two sessions on one file', async () => {
    const path = join(dir, 'shared.csv');
    copyFileSync(join(FIXTURES, 'people.csv'), path);
    const a = await acquireInstance({ kind: 'data', path, reader: 'read_csv' }, false, signal);
    const b = await acquireInstance({ kind: 'data', path, reader: 'read_csv' }, false, signal);
    const one = await a.instance.connect();
    const two = await b.instance.connect();
    try {
      await one.run('CREATE TABLE scratch AS SELECT 1 AS x');
      expect((await two.runAndReadAll('SELECT x FROM scratch')).getRowsJson()).toEqual([[1]]);
    } finally {
      one.closeSync();
      two.closeSync();
      await a.release();
      await b.release();
    }
  });
});
