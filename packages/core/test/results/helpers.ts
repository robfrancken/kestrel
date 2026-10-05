import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import {
  createResultStore,
  type ResultLimits,
  type ResultStoreHandle,
} from '../../src/runtime/results/store';
import { silentLogger } from '../../src/server/logger';

export const origin: OriginPort = { id: 'test-origin', windowId: null };

export function column(name: string, kind: ColumnMeta['kind'] = 'text'): ColumnMeta {
  return { name, typeName: kind, kind, nullable: true, source: null };
}

export const columns = (...names: string[]): ColumnMeta[] => names.map((n) => column(n));

/** Rows `[i, 'row i']` for i in [from, to). */
export function numbered(from: number, to: number): CellValue[][] {
  return Array.from({ length: to - from }, (_, k) => [from + k, `row ${from + k}`]);
}

export interface TestStore {
  store: ResultStoreHandle;
  tempDir: string;
  dispose(): void;
}

/** A store with its own temp directory, removed by `dispose()`. */
export function testStore(
  limits: Partial<ResultLimits> = {},
  now?: () => number,
  sharedTempDir?: string,
): TestStore {
  const root = mkdtempSync(path.join(tmpdir(), 'ft-results-'));
  const tempDir = sharedTempDir ?? path.join(root, 'tmp');
  const store = createResultStore({
    paths: { dataDir: root, tempDir, logsDir: path.join(root, 'logs') },
    logger: silentLogger,
    limits,
    ...(now ? { now } : {}),
  });
  return {
    store,
    tempDir,
    dispose() {
      store.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
