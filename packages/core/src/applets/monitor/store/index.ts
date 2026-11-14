import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { openPrivateDatabase } from '#core/store/sqlite/database';
import { createErrorsStore, type ErrorsStore } from './errors';
import { createLogsStore, type LogsStore } from './logs';
import { createSamplesStore, type SamplesStore } from './samples';
import { createScansStore, SCANS_SCHEMA, type ScansStore } from './scans';
import { MONITOR_DB_SCHEMA } from './schema';
import { createStateStore, type StateStore } from './state';
import { createVulnsStore, VULNS_DB_SCHEMA, type VulnsStore } from '../vulns/store';

export type { ErrorSighting } from './errors';
export type { DiscoveredLogSource, NewLogEntry, StoredLogSource } from './logs';
export type { SeriesQuery } from './samples';
export type { InventoryQuery, NewInventoryItem, ScansStore } from './scans';
export type { StoredService } from './state';
export {
  monitorGroupId,
  monitorGroupKey,
  monitorScanId,
  parseMonitorGroupId,
  parseMonitorScanId,
  timeMs,
} from './ids';

// Monitor applet design §4.12: a watched Server's monitor.db, at <dataDir>/monitor/<serverId>/monitor.db (folder 0700,
// files 0600, WAL, incremental auto-vacuum). Delete local data and removing the Server remove the folder.

/** A Server or Project id as a folder name: ids are UUIDs, so anything else is refused before it reaches a path. */
const SERVER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface MonitorStore
  extends SamplesStore, LogsStore, ErrorsStore, StateStore, ScansStore, VulnsStore {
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
    opened.exec(SCANS_SCHEMA);
    opened.exec(VULNS_DB_SCHEMA);
  });
  return {
    serverId,
    ...createSamplesStore(db),
    ...createLogsStore(db, serverId),
    ...createErrorsStore(db, serverId),
    ...createStateStore(db),
    ...createScansStore(db),
    ...createVulnsStore(db),
    transaction: (fn) => db.transaction(fn)(),
    vacuum(pages = 1000) {
      db.pragma(`incremental_vacuum(${Math.max(1, Math.trunc(pages))})`);
    },
    close: () => db.close(),
  };
}

/**
 * A local Project's scans (§4.6, WP 16.10), in a file of their own at <dataDir>/monitor-projects/<projectId>/scans.db
 * (folder 0700, file 0600): a Project has no Server's monitor.db. `create` false opens nothing that isn't there.
 */
export function openProjectScans(
  dataDir: string,
  projectId: string,
  create: boolean,
): (ScansStore & VulnsStore & { close(): void }) | null {
  if (!SERVER_ID.test(projectId)) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
  const file = path.join(dataDir, 'monitor-projects', projectId, 'scans.db');
  if (!create && !existsSync(file)) return null;
  const db = openPrivateDatabase(file, (opened) => {
    opened.exec(SCANS_SCHEMA);
    opened.exec(VULNS_DB_SCHEMA);
  });
  return { ...createScansStore(db), ...createVulnsStore(db), close: () => db.close() };
}

/** Removes a folder; only a real folder, never what a symlink points to. */
function removeRealDir(dir: string): void {
  try {
    if (!lstatSync(dir).isDirectory()) return;
  } catch {
    return;
  }
  rmSync(dir, { recursive: true, force: true });
}

/** Removes the Server's folder; only a real folder, never what a symlink points to. */
export function removeMonitorServerDir(dataDir: string, serverId: string): void {
  removeRealDir(monitorServerDir(dataDir, serverId));
}

/** A Server's or Project's id as the store makes them: a UUID. The monitor folder holds other things too (`osv`, `feeds.db`). */
const RECORD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Removes each folder in `root` named by a record id that `exists` no longer knows. Real folders only. */
function sweepRecordDirs(root: string, exists: (id: string) => boolean): void {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries)
    if (entry.isDirectory() && RECORD_UUID.test(entry.name) && !exists(entry.name))
      removeRealDir(path.join(root, entry.name));
}

/**
 * Removes the folder of every Server `exists` no longer knows (security review: a Server removed while unwatched with
 * its data kept, or before its next check, left its logs behind). Real folders only, never through a link.
 */
export function sweepMonitorServerDirs(dataDir: string, exists: (serverId: string) => boolean): void {
  sweepRecordDirs(path.join(dataDir, 'monitor'), exists);
}

/**
 * Removes the scans.db folder of every Project `exists` no longer knows (security review of #834: a removed Project's
 * scans stayed). Real folders only, never through a link.
 */
export function sweepMonitorProjectDirs(dataDir: string, exists: (projectId: string) => boolean): void {
  sweepRecordDirs(path.join(dataDir, 'monitor-projects'), exists);
}
