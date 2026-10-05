import path from 'node:path';

import type { CorePaths } from '../services';
import { createSqliteStore } from './sqlite';
import type { AppStore } from './types';

/** The app database's file name inside the data directory (spec 01 §8). */
export const STORE_FILE = 'suite.db';

/** History is pruned at startup and then this often (spec 01 §4.6). */
export const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Prunes history with the current `history.*` settings. Pruning is maintenance: a failure (a full disk, say) must not
 * stop or crash the core, and the next run retries it.
 */
function pruneHistory(store: AppStore): void {
  try {
    const settings = store.settings.get();
    store.history.prune({
      maxEntries: settings['history.maxEntries'],
      retentionDays: settings['history.retentionDays'],
    });
  } catch {
    // Retried at the next run.
  }
}

/**
 * Opens the app database: the SQLite store at `<dataDir>/suite.db` (spec 01 §4.6). Prunes history now and every 24
 * hours until the store is closed.
 */
export function openStore(paths: CorePaths): AppStore {
  const store = createSqliteStore(path.join(paths.dataDir, STORE_FILE));
  pruneHistory(store);
  const timer = setInterval(() => pruneHistory(store), PRUNE_INTERVAL_MS);
  timer.unref?.();
  return {
    ...store,
    close() {
      clearInterval(timer);
      store.close();
    },
  };
}
