import { lstatSync, rmSync } from 'node:fs';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { openPrivateDatabase } from '#core/store/sqlite/database';
import { createErrorsStore, type ErrorsStore } from './errors';
import { createLogsStore, type LogsStore } from './logs';
import { createSamplesStore, type SamplesStore } from './samples';
import { MONITOR_DB_SCHEMA } from './schema';
import { createStateStore, type StateStore } from './state';
import { createVulnsStore, VULNS_DB_SCHEMA, type VulnsStore } from '../vulns/store';

export type { ErrorSighting } from './errors';
export type { DiscoveredLogSource, NewLogEntry, StoredLogSource } from './logs';
export type { SeriesQuery } from './samples';
export type { StoredService } from './state';
export { monitorGroupId, monitorGroupKey, parseMonitorGroupId, timeMs } from './ids';

// Monitor applet design §4.12: a watched Server's monitor.db, at <dataDir>/monitor/<serverId>/monitor.db (folder 0700,
// files 0600, WAL, incremental auto-vacuum). Delete local data and removing the Server remove the folder.

/** A Server id as a folder name: ids are UUIDs, so anything else is refused before it reaches a path. */
const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface MonitorStore extends SamplesStore, LogsStore, ErrorsStore, StateStore, VulnsStore {
  readonly serverId: string;
  /** Runs `fn` in one transaction: a cycle's writes (§9). */
  transaction<T>(fn: () => T): T;
  /** Gives back at most `pages` free pages to the file system. */
  vacuum(pages?: number): void;
  close(): void;
}

export function monitorServerDir(dataDir: string, serverId: string): string {
  if (!SERVER_ID.test(serverId)) throw suiteError('INVALID_INPUT', 'Not a Server id');
  return path.join(dataDir, 'monitor', serverId);
}

export function openMonitorStore(dataDir: string, serverId: string): MonitorStore {
  const db = openPrivateDatabase(path.join(monitorServerDir(dataDir, serverId), 'monitor.db'), (opened) => {
    // Takes only on a file with no tables yet, or after a VACUUM.
    opened.pragma('auto_vacuum = INCREMENTAL');
    if (opened.pragma('auto_vacuum', { simple: true }) !== 2) opened.exec('VACUUM');
    opened.exec(MONITOR_DB_SCHEMA);
    opened.exec(VULNS_DB_SCHEMA);
  });
  return {
    serverId,
    ...createSamplesStore(db),
    ...createLogsStore(db, serverId),
    ...createErrorsStore(db, serverId),
    ...createStateStore(db),
    ...createVulnsStore(db),
    transaction: (fn) => db.transaction(fn)(),
    vacuum(pages = 1000) {
      db.pragma(`incremental_vacuum(${Math.max(1, Math.trunc(pages))})`);
    },
    close: () => db.close(),
  };
}

/** Removes the Server's folder; only a real folder, never what a symlink points to. */
export function removeMonitorServerDir(dataDir: string, serverId: string): void {
  const dir = monitorServerDir(dataDir, serverId);
  try {
    if (!lstatSync(dir).isDirectory()) return;
  } catch {
    return;
  }
  rmSync(dir, { recursive: true, force: true });
}
