import { statSync } from 'node:fs';
import { join } from 'node:path';

import type { CellValue, ObjectRef } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { duckdbDescriptor } from '../src';
import { params, tempDir, writeParquet } from './support';

// WP 5.4 acceptance 2 (DUCK-2, PERF-4): a Parquet file of about 1 GB opens as a table that pages and counts at once,
// and a query over it streams. Integration only (`pnpm test:integration packages/driver-duckdb`): writing the file
// takes a while and a gigabyte of disk.

const ROWS = 16_000_000;
const dir = tempDir();
const file = join(dir, 'big events.parquet');
const ref: ObjectRef = {
  connectionId: '',
  database: 'memory',
  schema: 'main',
  name: 'big events',
  kind: 'table',
};
const dialect = duckdbDescriptor.createDialect(null);
const signal = new AbortController().signal;
let session: DriverSession;

beforeAll(async () => {
  // Two 32-character hex columns per row, which Parquet barely compresses: about 1 GB.
  await writeParquet(
    file,
    `SELECT i AS id, md5(i::VARCHAR) AS a, md5((i * 7)::VARCHAR) AS b FROM range(${ROWS}) t(i)`,
  );
  console.info(`big events.parquet: ${(statSync(file).size / 1024 ** 3).toFixed(2)} GiB, ${ROWS} rows`);
  session = await duckdbDescriptor.connect(params({ file }), signal);
}, 600_000);
afterAll(() => session.close());

/** Runs `sql`, awaiting each batch, and answers the rows, the batch count and how long it took. */
async function timed(sql: string, batchSize = 1000) {
  const rows: CellValue[][] = [];
  let batches = 0;
  let inFlight = false;
  const started = performance.now();
  await session.execute(sql, {
    signal,
    batchSize,
    onColumns: () => undefined,
    async onRows(batch) {
      expect(inFlight).toBe(false);
      inFlight = true;
      batches++;
      rows.push(...batch);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight = false;
    },
  });
  return { rows, batches, ms: performance.now() - started };
}

describe('a 1 GB Parquet file', () => {
  it('pages its first 1,000 rows within 300 ms', async () => {
    const sql = await dialect.select({ ref, columns: null, filters: null, sort: [], limit: 1000, offset: 0 });
    const { rows, ms } = await timed(sql);
    console.info(`select … LIMIT 1000: ${ms.toFixed(0)} ms`);
    expect(rows).toHaveLength(1000);
    expect(ms).toBeLessThan(300);
  });

  it('counts its rows within 1 s', async () => {
    const { rows, ms } = await timed(await dialect.count({ ref, filters: null }));
    console.info(`count: ${ms.toFixed(0)} ms`);
    expect(rows).toEqual([[ROWS]]);
    expect(ms).toBeLessThan(1000);
  });

  it('streams a filtered query in batches, each one awaited', async () => {
    const { rows, batches, ms } = await timed(
      `SELECT id, a FROM ${dialect.qualify(ref)} WHERE a LIKE 'ff%'`,
      5000,
    );
    console.info(`WHERE a LIKE 'ff%': ${rows.length} rows in ${batches} batches, ${ms.toFixed(0)} ms`);
    expect(rows.length).toBeGreaterThan(50_000);
    expect(batches).toBeGreaterThan(1);
  });
});
