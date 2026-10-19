import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig, EventPayload } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import Database from 'better-sqlite3';
import { afterEach } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import type { MainClient, OriginPort } from '#core/services';
import { connectWindow } from '../safety/core';
import { connectionConfig, fakeMain } from '../runtime/fakes';

// A real core with a SQLite connection on a temporary file, for the transfer tests.

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

export interface TransferSetup {
  core: CoreHandle;
  client: CoreClient;
  origin: OriginPort;
  /** A scratch directory, removed after the test. */
  dir: string;
  /** The SQLite database file behind connection 'conn-1'. */
  dbFile: string;
  /** Runs SQL directly on the database file. */
  sql(text: string): void;
  /** Resolves with the job's job.finished payload. */
  finished(jobId: string, timeoutMs?: number): Promise<EventPayload<'job.finished'>>;
}

export function setupTransfer(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    init?: string;
    /** The main process (default: fakeMain's, which approves every program). */
    main?: MainClient;
  } = {},
): TransferSetup {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-transfer-'));
  const dbFile = path.join(dir, 'data.db');
  const db = new Database(dbFile);
  if (options.init) db.exec(options.init);
  db.close();
  const store = createMemoryStore();
  store.connections.save(
    connectionConfig({
      engine: 'sqlite',
      name: 'Local',
      host: null,
      port: null,
      user: null,
      database: null,
      file: dbFile,
      ...options.config,
    }),
  );
  // ROB-121: the user chose the database file in the connection form (a durable `database` grant), and the one-time
  // seed has nothing left to do, so no test races it. The data folder is beside the file: the core never opens a file
  // in its own folders.
  store.savedPathGrants.put({
    kind: 'database',
    path: realpathSync(dbFile),
    chosen: dbFile,
    folderId: null,
    chosenAt: new Date().toISOString(),
  });
  store.savedPathGrants.clearSeedMarker();
  const core = startCore({
    parentPort: null,
    paths: {
      dataDir: path.join(dir, 'data'),
      tempDir: path.join(dir, 'tmp'),
      logsDir: path.join(dir, 'logs'),
    },
    store,
    logger: silentLogger,
    validateResults: true,
    main: options.main ?? fakeMain().main,
  });
  const { client, origin } = connectWindow(core);
  const seen = new Map<string, EventPayload<'job.finished'>>();
  const waiting = new Map<string, (p: EventPayload<'job.finished'>) => void>();
  client.on('job.finished', (payload) => {
    seen.set(payload.jobId, payload);
    waiting.get(payload.jobId)?.(payload);
  });
  cleanups.push(() => {
    core.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    core,
    client,
    origin,
    dir,
    dbFile,
    sql(text) {
      const conn = new Database(dbFile);
      try {
        conn.exec(text);
      } finally {
        conn.close();
      }
    },
    finished(jobId, timeoutMs = 10_000) {
      const done = seen.get(jobId);
      if (done) return Promise.resolve(done);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Job ${jobId} did not finish`)), timeoutMs);
        waiting.set(jobId, (p) => {
          clearTimeout(timer);
          resolve(p);
        });
      });
    },
  };
}
