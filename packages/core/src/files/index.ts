import type { SqlFileRead, SqlFileStat, SqlFileWriteResult } from '@suite/contracts';

import type { CorePaths, CoreServices, Logger } from '../services';
import type { AppStore } from '../store/types';
import { createSqlFileGrants } from './grants';
import { createHashCache } from './hash-cache';
import { createPathGrants, type PathGrants } from './path-grants';
import { readSqlFile } from './read';
import { createSavedPathGrants, type SavedPathGrants } from './saved-grants';
import { statSqlFiles } from './stat';
import { writeSqlFile, type SqlFileWrite } from './write';

// sqlFiles.* (database 1.x §6.2, §6.3): the core reads and writes the SQL files query tabs are backed by; the
// renderer never touches the file system, and the core only touches the files the user chose (grants.ts).

export interface SqlFiles {
  read(path: string): Promise<SqlFileRead>;
  write(params: SqlFileWrite): Promise<SqlFileWriteResult>;
  stat(paths: readonly string[]): Promise<SqlFileStat[]>;
  /** Main's grants (server/ports.ts): the user chose these files. */
  grant(paths: readonly string[]): Promise<void>;
  forget(keep: readonly string[]): Promise<void>;
}

export function createSqlFiles(deps: {
  paths: CorePaths;
  logger: Logger;
  store: Pick<AppStore, 'sqlFileGrants' | 'workspace'>;
}): SqlFiles {
  const grants = createSqlFileGrants({ store: deps.store });
  const shared = { paths: deps.paths, logger: deps.logger, hashes: createHashCache(), grants };
  return {
    read: (path) => readSqlFile(path, shared),
    write: (params) => writeSqlFile(params, shared),
    stat: (paths) => statSqlFiles(paths, shared),
    grant: (paths) => grants.grant(paths),
    forget: (keep) => grants.forget(keep),
  };
}

const registry = new WeakMap<CoreServices, SqlFiles>();

/** The core's SQL files, one per CoreServices (its hash cache lives as long as the core). */
export function sqlFilesOf(services: CoreServices): SqlFiles {
  let files = registry.get(services);
  if (files === undefined) {
    files = createSqlFiles({ paths: services.paths, logger: services.logger, store: services.store });
    registry.set(services, files);
  }
  return files;
}

const pathGrants = new WeakMap<CoreServices, PathGrants>();

/** The core's grants for the transfer and import/export methods (path-grants.ts), one per CoreServices. */
export function pathGrantsOf(services: CoreServices): PathGrants {
  let grants = pathGrants.get(services);
  if (grants === undefined) {
    grants = createPathGrants({ paths: services.paths });
    pathGrants.set(services, grants);
  }
  return grants;
}

const savedGrants = new WeakMap<AppStore, SavedPathGrants>();

/**
 * The core's grants for saved database files, keys and project folders (saved-grants.ts), one per store, where they
 * live: the runtime, built before the rest of the services, and the handlers share it.
 */
export function savedGrantsOf(services: Pick<CoreServices, 'store' | 'paths' | 'logger'>): SavedPathGrants {
  let grants = savedGrants.get(services.store);
  if (grants === undefined) {
    grants = createSavedPathGrants({ store: services.store, paths: services.paths, logger: services.logger });
    savedGrants.set(services.store, grants);
  }
  return grants;
}
