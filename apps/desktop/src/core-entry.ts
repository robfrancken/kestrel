import { tmpdir } from 'node:os';
import path from 'node:path';

import { startCore } from '@freetable/core';
import Database from 'better-sqlite3';

// The core utility process (spec 01 §2.2). The main process sets FREETABLE_DATA_DIR before forking it.

/**
 * Fails fast if the native module can't load in the utility process, so the smoke and packaged tests catch a broken
 * native build (WP 0.1 acceptance criterion 2) before WP 1.7's store depends on it.
 */
function assertSqliteLoads(): void {
  const db = new Database(':memory:');
  db.prepare('select sqlite_version()').get();
  db.close();
}

assertSqliteLoads();

const dataDir = process.env['FREETABLE_DATA_DIR'] ?? path.join(tmpdir(), 'freetable-data');
startCore({
  parentPort: process.parentPort,
  paths: {
    dataDir,
    tempDir: path.join(tmpdir(), `freetable-${process.pid}`),
    logsDir: path.join(dataDir, 'logs'),
  },
});
