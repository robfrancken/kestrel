import type { CorePaths } from '../services';
import { createMemoryStore } from './memory';
import type { AppStore } from './types';

/**
 * Opens the app database. WP 0.2 stub: an in-memory store, so nothing persists yet. WP 1.7 replaces this with the
 * SQLite store at `<dataDir>/freetable.db` (spec 01 §4.6).
 */
export const openStore: (paths: CorePaths) => AppStore = () => createMemoryStore();
