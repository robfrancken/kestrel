import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ConnectParams, DriverSession, ExecuteResult } from '@suite/driver-api';
import { afterAll } from 'vitest';

// Helpers for the DuckDB driver's tests. DuckDB runs in process, so the tests use a real database: no Docker.

export function params(overrides: Partial<ConnectParams> = {}): ConnectParams {
  return {
    host: null,
    port: null,
    socketPath: null,
    user: null,
    password: null,
    database: null,
    file: ':memory:',
    ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'suite-test',
    connectTimeoutMs: 10_000,
    statementTimeoutMs: null,
    ...overrides,
  };
}

/** A new empty folder under the OS temp folder, removed after the test file. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'suite-duckdb-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Writes a Parquet file from `sql` with a test-only, unlocked DuckDB instance (the driver's own are locked down and
 * can't write files).
 */
export async function writeParquet(path: string, sql: string): Promise<void> {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    await connection.run(`COPY (${sql}) TO '${path.replaceAll("'", "''")}' (FORMAT parquet)`);
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

/** The fixtures folder of the repository (test/fixtures/duckdb). */
export const FIXTURES = join(import.meta.dirname, '../../../test/fixtures/duckdb');

/** Runs one statement and collects what it streams. */
export async function run(
  session: DriverSession,
  sql: string,
  options: { batchSize?: number; params?: CellValue[]; signal?: AbortSignal } = {},
): Promise<{ columns: ColumnMeta[]; rows: CellValue[][]; result: ExecuteResult; batches: number }> {
  const columns: ColumnMeta[] = [];
  const rows: CellValue[][] = [];
  let batches = 0;
  const result = await session.execute(sql, {
    signal: options.signal ?? new AbortController().signal,
    batchSize: options.batchSize ?? 1000,
    onColumns: (c) => columns.push(...c),
    onRows: (batch) => {
      batches++;
      rows.push(...batch);
      return Promise.resolve();
    },
    ...(options.params ? { params: options.params } : {}),
  });
  return { columns, rows, result, batches };
}
