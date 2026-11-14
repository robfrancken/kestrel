import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach } from 'vitest';

import { openMonitorStore, type MonitorStore } from '../index';

// A fresh monitor.db per test, in its own temporary data folder.

export const SERVER_ID = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f';

export function useMonitorStore(): { readonly store: MonitorStore; readonly dataDir: string } {
  let dataDir = '';
  let store: MonitorStore | null = null;
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-store-'));
    store = openMonitorStore(dataDir, SERVER_ID);
  });
  afterEach(() => {
    store?.close();
    store = null;
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    get store() {
      if (!store) throw new Error('No store outside a test');
      return store;
    },
    get dataDir() {
      return dataDir;
    },
  };
}
