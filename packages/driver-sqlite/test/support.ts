import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import type { ConnectParams } from '@suite/driver-api';
import { afterAll, afterEach } from 'vitest';

// Shared helpers for the driver's tests: temp folders that clean up after each test, and ConnectParams.

/** Folders deleted after the current test, and after the whole file. */
const perTest: string[] = [];
const perFile: string[] = [];

const remove = (folders: string[]) => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
};
afterEach(() => remove(perTest));
afterAll(() => remove(perFile));

/** Which cleanup a temp folder belongs to: 'test' (the default) or 'file', for folders made in beforeAll. */
type Scope = 'test' | 'file';

/** A fresh folder that is deleted after the current test (or the whole file). */
export function tempDir(scope: Scope = 'test'): string {
  const folder = mkdtempSync(join(tmpdir(), 'suite-sqlite-'));
  (scope === 'test' ? perTest : perFile).push(folder);
  return folder;
}

/** A path in a fresh temp folder; the file does not exist yet. */
export function tempFile(name = 'test.db', scope: Scope = 'test'): string {
  return join(tempDir(scope), name);
}

/** Creates a database file by running `sql` with better-sqlite3 directly, outside the driver. */
export function seedFile(
  sql = 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)',
  name?: string,
  scope: Scope = 'test',
): string {
  const file = tempFile(name, scope);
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
