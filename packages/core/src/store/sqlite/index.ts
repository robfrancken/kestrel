import { suiteError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { MemoryStoreOptions } from '../memory';
import type { AppStore } from '../types';
import type { RepoContext } from './context';
import { createCodeRunsRepo } from './code-runs';
import { createCodeScratchpadsRepo } from './code-scratchpads';
import { createConnectionsRepo } from './connections';
import { openDatabase } from './database';
import { createEgressLedgerRepo } from './egress-ledger';
import { createGroupsRepo } from './groups';
import { createHistoryRepo } from './history';
import { createKnownHostsRepo } from './known-hosts';
import { createNotificationsRepo } from './notifications';
import { createProgramApprovalsRepo } from './program-approvals';
import { createProjectLinksRepo } from './project-links';
import { createProjectsRepo } from './projects';
import { createReviewResultsRepo } from './review-results';
import { createReviewSessionsRepo } from './review-sessions';
import { createReviewSubmissionsRepo } from './review-submissions';
import { createSavedQueriesRepo } from './saved-queries';
import { createSecretsRepo } from './secrets';
import { createServerSecretsRepo } from './server-secrets';
import { createServersRepo } from './servers';
import { createSettingsRepo } from './settings';
import { createSavedPathGrantsRepo } from './saved-path-grants';
import { createSqlFileGrantsRepo } from './sql-file-grants';
import { createTimelineRepo } from './timeline';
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
      if (closed) throw suiteError('INTERNAL', 'The app store is closed');
    },
  };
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
    settings: createSettingsRepo(ctx),
    uiState: createUiStateRepo(ctx),
    projects: createProjectsRepo(ctx),
    projectLinks: createProjectLinksRepo(ctx),
    servers: createServersRepo(ctx),
    serverSecrets: createServerSecretsRepo(ctx),
    codeScratchpads: createCodeScratchpadsRepo(ctx),
    codeRuns: createCodeRunsRepo(ctx),
    timeline: createTimelineRepo(ctx),
    notifications: createNotificationsRepo(ctx),
    egressLedger: createEgressLedgerRepo(ctx),
    programApprovals: createProgramApprovalsRepo(ctx),
    savedPathGrants: createSavedPathGrantsRepo(ctx),
    sqlFileGrants: createSqlFileGrantsRepo(ctx),
    reviewSessions: createReviewSessionsRepo(ctx),
    reviewResults: createReviewResultsRepo(ctx),
    reviewSubmissions: createReviewSubmissionsRepo(ctx),
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
