import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig, HistoryEntry } from '@suite/contracts';
import { afterEach, beforeEach } from 'vitest';

import { createMemoryStore, type MemoryStoreOptions } from '../../src/store/memory';
import { createSqliteStore } from '../../src/store/sqlite';
import type { AppStore } from '../../src/store/types';

// Shared by the repository tests: the same cases run against the memory store (the behavioural reference) and the
// SQLite store, so the two stay equivalent.

export const STORES: [string, (options: MemoryStoreOptions, dir: string) => AppStore][] = [
  ['memory', (options) => createMemoryStore(options)],
  ['sqlite', (options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options)],
];

export interface StoreFixture {
  store: AppStore;
  dir: string;
  /** The pinned clock; assign to move time. */
  clock: { now: string };
}

/** Registers before/after hooks that give each case a fresh store with a pinned clock and counting ids. */
export function useStore(make: (options: MemoryStoreOptions, dir: string) => AppStore): StoreFixture {
  const fixture = { clock: { now: '' } } as StoreFixture;
  beforeEach(() => {
    fixture.clock.now = '2026-10-02T10:00:00.000Z';
    let ids = 0;
    fixture.dir = mkdtempSync(path.join(tmpdir(), 'suite-store-'));
    fixture.store = make(
      { now: () => fixture.clock.now, newId: () => `id-${String(++ids).padStart(6, '0')}` },
      fixture.dir,
    );
  });
  afterEach(() => {
    fixture.store.close();
    rmSync(fixture.dir, { recursive: true, force: true });
  });
  return fixture;
}

export const connection = (
  id: string,
  extra: Partial<ConnectionConfig> = {},
): Omit<ConnectionConfig, 'storedSecrets'> => ({
  id,
  name: `conn ${id}`,
  engine: 'postgres',
  groupId: null,
  order: 0,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  createdAt: '2026-10-02T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  lastUsedAt: null,
  ...extra,
});

export const historyEntry = (
  executedAt: string,
  extra: Partial<HistoryEntry> = {},
): Omit<HistoryEntry, 'id'> => ({
  connectionId: 'c1',
  connectionName: 'one',
  database: null,
  sql: 'SELECT 1',
  executedAt,
  durationMs: 1,
  status: 'ok',
  rowCount: 1,
  rowsAffected: null,
  errorMessage: null,
  origin: 'editor',
  ...extra,
});
