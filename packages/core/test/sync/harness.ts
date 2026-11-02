import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig } from '@suite/contracts';
import { afterEach } from 'vitest';

import { validateRunnable } from '#core/runtime/runnable';
import { createDriverRegistry } from '#core/server/drivers';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore } from '#core/store/types';
import { resolveItems, runSync, type EngineDeps, type RunReport } from '#core/sync/engine';
import type { SyncRoot } from '#core/sync/folder';
import { encodeFile } from '#core/sync/format';
import { folderTransport, type Transport } from '#core/sync/transport';

// WP 5.20 PR 4: computers that sync through one folder. Each has its own SQLite store in a temp data folder; all share
// a clock the test moves, so "later" is under the test's control.

const dirs: string[] = [];
const stores: AppStore[] = [];
afterEach(() => {
  clock.now = new Date(START);
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function tempDir(prefix = 'suite-sync-'): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

export const MANIFEST = {
  format: 'suite-sync',
  version: 1,
  createdAt: '2026-11-03T00:00:00.000Z',
  encryption: null,
};

/** A sync folder with a manifest, as configure leaves it. */
export function sharedFolder(): SyncRoot {
  const dir = tempDir('suite-sync-folder-');
  writeFileSync(path.join(dir, 'manifest.json'), encodeFile(MANIFEST));
  return { path: dir, realPath: dir };
}

const START = '2026-11-03T10:00:00.000Z';

/** The test's clock, shared by every machine: `tick` moves it on. */
export const clock = {
  now: new Date(START),
  tick(minutes = 1): void {
    this.now = new Date(this.now.getTime() + minutes * 60_000);
  },
};

export interface Machine {
  name: string;
  store: AppStore;
  deps: EngineDeps;
  transport: Transport;
  events: { event: string; payload: unknown }[];
  warnings: unknown[];
  run(signal?: AbortSignal): Promise<RunReport>;
  resolve(itemIds: string[], keep: 'local' | 'remote'): Promise<void>;
}

export function machine(
  name: string,
  root: SyncRoot,
  options: Partial<EngineDeps> = {},
  through?: Transport,
): Machine {
  const store = createSqliteStore(path.join(tempDir(`suite-sync-${name}-`), 'suite.db'), {
    now: () => clock.now.toISOString(),
  });
  stores.push(store);
  const events: Machine['events'] = [];
  const warnings: unknown[] = [];
  const drivers = createDriverRegistry([]);
  const deps: EngineDeps = {
    store,
    events: { broadcast: (event, payload) => void events.push({ event, payload }) },
    machine: { id: `machine-${name}`, label: name },
    now: () => clock.now,
    logger: { warn: (...args) => void warnings.push(args) },
    fileOptions: () => new Set(['sslrootcert']),
    validateConnection: (draft) => validateRunnable({ drivers }, draft),
    ...options,
  };
  const transport = through ?? folderTransport(root, () => null);
  return {
    name,
    store,
    deps,
    transport,
    events,
    warnings,
    run: (signal) => runSync(deps, transport, signal),
    resolve: (itemIds, keep) => resolveItems(deps, itemIds, keep),
  };
}

export const connection = (
  id: string,
  extra: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {},
): Omit<ConnectionConfig, 'storedSecrets'> => ({
  id,
  name: `conn ${id.slice(-4)}`,
  engine: 'postgres',
  groupId: null,
  order: 0,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  createdAt: clock.now.toISOString(),
  updatedAt: clock.now.toISOString(),
  lastUsedAt: null,
  ...extra,
});

/** A UUIDv7-shaped id ending in `n`, as the app makes them (SYNC_ID_PATTERN takes it). */
export const id = (n: number): string => `0191f0a0-0000-7000-8000-${String(n).padStart(12, '0')}`;
