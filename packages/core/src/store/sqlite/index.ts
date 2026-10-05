import { ftError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { MemoryStoreOptions } from '../memory';
import type { AppStore } from '../types';
import type { RepoContext } from './context';
import { createConnectionsRepo } from './connections';
import { openDatabase } from './database';
import { createGroupsRepo } from './groups';
import { createHistoryRepo } from './history';
import { createKnownHostsRepo } from './known-hosts';
import { createSavedQueriesRepo } from './saved-queries';
import { createSecretsRepo } from './secrets';
import { createUiStateRepo } from './ui-state';
import { createDraftsRepo, createWorkspaceRepo } from './workspace';

export type SqliteStoreOptions = MemoryStoreOptions;

/**
 * The SQLite AppStore (spec 02 §6.1, 01 §4.6) over the database at `file`, created and migrated if needed. Every call
 * is synchronous. It behaves exactly like `createMemoryStore()`: the repository tests run against both.
 */
export function createSqliteStore(file: string, options: SqliteStoreOptions = {}): AppStore {
  const db = openDatabase(file);
  let closed = false;
  const ctx: RepoContext = {
    db,
    now: options.now ?? (() => new Date().toISOString()),
    newId: options.newId ?? (() => uuidv7()),
    open() {
      if (closed) throw ftError('INTERNAL', 'The app store is closed');
    },
  };
  const pending = (): never => {
    throw ftError('UNSUPPORTED', 'Not implemented yet (WP 1.7)');
  };
  const unimplemented = new Proxy({}, { get: () => pending }) as never;
  const secrets = createSecretsRepo(ctx);
  return {
    connections: createConnectionsRepo(ctx, secrets),
    groups: createGroupsRepo(ctx),
    secrets,
    knownHosts: createKnownHostsRepo(ctx),
    history: createHistoryRepo(ctx),
    savedQueries: createSavedQueriesRepo(ctx),
    workspace: createWorkspaceRepo(ctx),
    drafts: createDraftsRepo(ctx),
    settings: unimplemented,
    uiState: createUiStateRepo(ctx),
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
