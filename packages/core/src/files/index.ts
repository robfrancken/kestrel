import type { SqlFileRead, SqlFileStat, SqlFileWriteResult } from '@suite/contracts';

import type { CorePaths, CoreServices, Logger } from '../services';
import { createHashCache } from './hash-cache';
import { readSqlFile } from './read';
import { statSqlFiles } from './stat';
import { writeSqlFile, type SqlFileWrite } from './write';

// sqlFiles.* (database 1.x §6.2, §6.3): the core reads and writes the SQL files query tabs are backed by; the
// renderer never touches the file system.

export interface SqlFiles {
  read(path: string): Promise<SqlFileRead>;
  write(params: SqlFileWrite): Promise<SqlFileWriteResult>;
  stat(paths: readonly string[]): Promise<SqlFileStat[]>;
}

export function createSqlFiles(deps: { paths: CorePaths; logger: Logger }): SqlFiles {
  const shared = { ...deps, hashes: createHashCache() };
  return {
    read: (path) => readSqlFile(path, shared),
    write: (params) => writeSqlFile(params, shared),
    stat: (paths) => statSqlFiles(paths, shared),
  };
}

const registry = new WeakMap<CoreServices, SqlFiles>();

/** The core's SQL files, one per CoreServices (its hash cache lives as long as the core). */
export function sqlFilesOf(services: CoreServices): SqlFiles {
  let files = registry.get(services);
  if (files === undefined) {
    files = createSqlFiles({ paths: services.paths, logger: services.logger });
    registry.set(services, files);
  }
  return files;
}
