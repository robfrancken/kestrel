import path from 'node:path';

import {
  SQL_FILE_GRANT_MESSAGE,
  SQL_FILE_GRANT_PATHS_MAX,
  SQL_FILE_GRANT_RESULT_MESSAGE,
} from '../shared/handshake';
import type { UtilityProcessLike } from './main-rpc';

// ROB-89: the core only touches the SQL files the user chose, and the main process tells it which: what its open and
// save dialogs returned, and the .sql files the OS opened with the app. Grants go over the core's parent port, where
// no renderer can post, and the renderer gets the paths only once the core answered, so its first sqlFiles call finds
// the grant.

/** How long a grant waits for the core; then the renderer gets its paths anyway, and the core says why it refuses. */
export const GRANT_TIMEOUT_MS = 5000;

/** Files the OS opens with the app are granted only when they are SQL files. */
export const isSqlFile = (file: string): boolean => path.extname(file).toLowerCase() === '.sql';

export interface FileGrants {
  /** Sends grants to this core from now on, starting with those that are waiting for an answer. */
  attach(core: UtilityProcessLike): void;
  /** Resolves once the core recorded these paths, or after the timeout. */
  grant(paths: readonly string[]): Promise<void>;
}

export function createFileGrants(options: { timeoutMs?: number } = {}): FileGrants {
  const timeoutMs = options.timeoutMs ?? GRANT_TIMEOUT_MS;
  let core: UtilityProcessLike | null = null;
  let nextId = 1;
  const waiting = new Map<number, { paths: string[]; done: () => void }>();

  const send = (id: number, paths: string[]): void => {
    try {
      core?.postMessage({ type: SQL_FILE_GRANT_MESSAGE, id, paths });
    } catch {
      // The core is gone: the next one gets it on attach.
    }
  };

  return {
    attach(child) {
      core = child;
      child.on('message', (message) => {
        const data = message as { type?: unknown; id?: unknown } | null;
        if (data?.type === SQL_FILE_GRANT_RESULT_MESSAGE && typeof data.id === 'number')
          waiting.get(data.id)?.done();
      });
      child.on('exit', () => {
        if (core === child) core = null;
      });
      // A grant the previous core never answered (it crashed, or none was running) goes to this one.
      for (const [id, entry] of waiting) send(id, entry.paths);
    },
    async grant(paths) {
      // One message per batch the core takes; it drops a longer one.
      const batches: string[][] = [];
      for (let start = 0; start < paths.length; start += SQL_FILE_GRANT_PATHS_MAX)
        batches.push(paths.slice(start, start + SQL_FILE_GRANT_PATHS_MAX));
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
              waiting.set(id, { paths: batch, done });
              send(id, batch);
            }),
        ),
      );
    },
  };
}
