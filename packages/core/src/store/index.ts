import path from 'node:path';

import type { CorePaths } from '../services';
import { createSqliteStore } from './sqlite';
import type { AppStore } from './types';

/** The app database's file name inside the data directory (spec 01 §8). */
export const STORE_FILE = 'suite.db';

/** Opens the app database: the SQLite store at `<dataDir>/suite.db` (spec 01 §4.6). */
export const openStore = (paths: CorePaths): AppStore =>
  createSqliteStore(path.join(paths.dataDir, STORE_FILE));
