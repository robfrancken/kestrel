import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import type { ConnectParams } from '@suite/driver-api';
import { afterEach } from 'vitest';

// Shared helpers for the driver's tests: temp folders that clean up after each test, and ConnectParams.

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A fresh folder that is deleted after the current test. */
export function tempDir(): string {
  const folder = mkdtempSync(join(tmpdir(), 'suite-sqlite-'));
  folders.push(folder);
  return folder;
}

/** A path in a fresh temp folder; the file does not exist yet. */
export function tempFile(name = 'test.db'): string {
  return join(tempDir(), name);
}

/** Creates a database file by running `sql` with better-sqlite3 directly, outside the driver. */
export function seedFile(sql = 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)', name?: string): string {
  const file = tempFile(name);
  const db = new Database(file);
  db.exec(sql);
  db.close();
  return file;
}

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

export const signal = (): AbortSignal => new AbortController().signal;
