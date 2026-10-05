import { tmpdir } from 'node:os';
import path from 'node:path';

import { startCore } from '@suite/core';
import Database from 'better-sqlite3';

import { parseCoreArgs } from './main/core-args';
import { SHUTDOWN_MESSAGE } from './shared/handshake';

// The core utility process (spec 01 §2.2). The main process forks it with its paths and log level (core-args.ts).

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

const args = parseCoreArgs(process.argv, process.env);
// The main process's log, for diagnostics (spec 01 §4.10); it sits in the same logs folder as the core's.
if (args.mainLogFile) process.env['SUITE_MAIN_LOG'] = args.mainLogFile;

const core = startCore({
  parentPort: process.parentPort,
  logLevel: args.logLevel,
  paths: {
    dataDir: args.dataDir,
    tempDir: path.join(tmpdir(), `suite-${process.pid}`),
    logsDir: path.join(args.dataDir, 'logs'),
  },
});

// Graceful shutdown on quit (WP 1.8 item 2): close every window and connection, then exit. The main process kills
// the core if this takes more than 3 s.
process.parentPort.on('message', (event: { data: unknown }) => {
  if ((event.data as { type?: unknown } | null)?.type !== SHUTDOWN_MESSAGE) return;
  try {
    core.close();
  } finally {
    process.exit(0);
  }
});
