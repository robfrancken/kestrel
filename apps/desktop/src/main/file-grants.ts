import path from 'node:path';

import {
  FILE_GRANT_MESSAGE,
  FILE_GRANT_PATHS_MAX,
  FILE_GRANT_RESULT_MESSAGE,
  type FileGrantAccess,
} from '../shared/handshake';
import type { UtilityProcessLike } from './main-rpc';

// ROB-89, ROB-99: the core only touches the files the user chose, and the main process tells it which: what its open,
// save and directory dialogs returned (dialog-options.ts `dialogGrants` decides the kind), and the .sql files the OS
// opened with the app. Grants go over the core's parent port, where no renderer can post, and the renderer gets the
// paths only once the core answered, so its first call finds the grant.

/** How long a grant waits for the core; then the renderer gets its paths anyway, and the core says why it refuses. */
export const GRANT_TIMEOUT_MS = 5000;

/** Files the OS opens with the app are granted only when they are SQL or database files (`osOpenGrants`). */
export const isSqlFile = (file: string): boolean => path.extname(file).toLowerCase() === '.sql';

/** SQLite's files, and DuckDB's databases and the data files it opens read-only as tables (WP 5.4). */
const DATABASE_EXTENSIONS = new Set([
  '.sqlite',
  '.sqlite3',
  '.db',
  '.db3',
  '.duckdb',
  '.ddb',
  '.parquet',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.ndjson',
]);

/**
 * ROB-121: the grants for files the OS opened with the app: `.sql` files for `sql`, database files for `database`,
 * case-insensitive. Anything else is granted nothing. The core checks the real path again.
 */
export function osOpenGrants(paths: readonly string[]): { access: FileGrantAccess; paths: string[] }[] {
  const sql = paths.filter(isSqlFile);
  const database = paths.filter((file) => DATABASE_EXTENSIONS.has(path.extname(file).toLowerCase()));
  return [
    ...(sql.length > 0 ? [{ access: 'sql' as const, paths: sql }] : []),
    ...(database.length > 0 ? [{ access: 'database' as const, paths: database }] : []),
  ];
}

export interface FileGrants {
  /** Sends grants to this core from now on, starting with those that are waiting for an answer. */
  attach(core: UtilityProcessLike): void;
  /** Resolves once the core recorded these paths for `access`, or after the timeout. */
  grant(access: FileGrantAccess, paths: readonly string[]): Promise<void>;
}

export function createFileGrants(options: { timeoutMs?: number } = {}): FileGrants {
  const timeoutMs = options.timeoutMs ?? GRANT_TIMEOUT_MS;
  let core: UtilityProcessLike | null = null;
  let nextId = 1;
  const waiting = new Map<number, { access: FileGrantAccess; paths: string[]; done: () => void }>();

  const send = (id: number, access: FileGrantAccess, paths: string[]): void => {
    try {
      core?.postMessage({ type: FILE_GRANT_MESSAGE, id, access, paths });
    } catch {
      // The core is gone: the next one gets it on attach.
    }
  };

  return {
    attach(child) {
      core = child;
      child.on('message', (message) => {
        const data = message as { type?: unknown; id?: unknown } | null;
        if (data?.type === FILE_GRANT_RESULT_MESSAGE && typeof data.id === 'number')
          waiting.get(data.id)?.done();
      });
      child.on('exit', () => {
        if (core === child) core = null;
      });
      // A grant the previous core never answered (it crashed, or none was running) goes to this one.
      for (const [id, entry] of waiting) send(id, entry.access, entry.paths);
    },
    async grant(access, paths) {
      // One message per batch the core takes; it drops a longer one.
      const batches: string[][] = [];
      for (let start = 0; start < paths.length; start += FILE_GRANT_PATHS_MAX)
        batches.push(paths.slice(start, start + FILE_GRANT_PATHS_MAX));
      await Promise.all(
        batches.map(
          (batch) =>
            new Promise<void>((resolve) => {
              const id = nextId++;
              const done = (): void => {
                clearTimeout(timer);
                waiting.delete(id);
                resolve();
              };
              const timer = setTimeout(done, timeoutMs);
              waiting.set(id, { access, paths: batch, done });
              send(id, access, batch);
            }),
        ),
      );
    },
  };
}
