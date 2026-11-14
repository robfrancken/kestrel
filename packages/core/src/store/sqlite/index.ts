import { suiteError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { withChangeHook } from '../change-hook';
import type { MemoryStoreOptions } from '../memory';
import type { AppStore } from '../types';
import type { RepoContext } from './context';
import { createAccountSecretsRepo } from './account-secrets';
import { createAccountsRepo } from './accounts';
import { createAiRepo } from './ai';
import { createCodeRunsRepo } from './code-runs';
import { createCodeScratchpadsRepo } from './code-scratchpads';
import { createConnectionsRepo } from './connections';
import { openDatabase } from './database';
import { createDeployRunsRepo } from './deploy-runs';
import { createDeploySmokeRunsRepo } from './deploy-smoke-runs';
import { createEgressLedgerRepo } from './egress-ledger';
import { createGroupsRepo } from './groups';
import { createHistoryRepo } from './history';
import { createKnownHostsRepo } from './known-hosts';
import { createMcpRepo } from './mcp';
import { createNotificationsRepo } from './notifications';
import { createPluginInstallsRepo, createPluginRegistryCacheRepo } from './plugins';
import { createProgramApprovalsRepo } from './program-approvals';
import { createProjectLinksRepo } from './project-links';
import { createProjectsRepo } from './projects';
import { createReviewResultsRepo } from './review-results';
import { createReviewSessionsRepo } from './review-sessions';
import { createReviewEvidenceRepo } from './review-evidence';
import { createReviewNotesRepo } from './review-notes';
import { createReviewBrowseHostsRepo, createReviewCapturesRepo } from './review-captures';
import { createReviewFindingsRepo } from './review-findings';
import { createReviewSubmissionsRepo } from './review-submissions';
import { createSavedQueriesRepo } from './saved-queries';
import { createSecretsRepo } from './secrets';
import { createProvisionRunsRepo } from './provision-runs';
import { createServerAuditsRepo } from './server-audits';
import { createMonitorAlertsRepo, createMonitorServersRepo } from './monitor';
import { createServerJobsRepo } from './server-jobs';
import { createServerSecretsRepo } from './server-secrets';
import { createServersRepo } from './servers';
import { createSettingsRepo } from './settings';
import { createSavedPathGrantsRepo } from './saved-path-grants';
import {
  createNativeServicesRepo,
  createSiteCaRepo,
  createSiteProcessesRepo,
  createSiteSharesRepo,
  createSitesRepo,
  createSiteSystemChangesRepo,
  createTunnelSecretsRepo,
  createLocalS3KeysRepo,
} from './sites';
import { createSnapshotsRepo } from './snapshots';
import { createSqlFileGrantsRepo } from './sql-file-grants';
import { createSyncRepo } from './sync';
import { createTimelineRepo } from './timeline';
import { createTrackedProcessesRepo } from './tracked-processes';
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
  return withChangeHook({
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
    accounts: createAccountsRepo(ctx),
    accountSecrets: createAccountSecretsRepo(ctx),
    deployRuns: createDeployRunsRepo(ctx),
    deploySmokeRuns: createDeploySmokeRunsRepo(ctx),
    serverJobs: createServerJobsRepo(ctx),
    provisionRuns: createProvisionRunsRepo(ctx),
    serverAudits: createServerAuditsRepo(ctx),
    monitorServers: createMonitorServersRepo(ctx),
    monitorAlerts: createMonitorAlertsRepo(ctx),
    codeScratchpads: createCodeScratchpadsRepo(ctx),
    codeRuns: createCodeRunsRepo(ctx),
    sites: createSitesRepo(ctx),
    siteProcesses: createSiteProcessesRepo(ctx),
    siteCa: createSiteCaRepo(ctx),
    siteSystemChanges: createSiteSystemChangesRepo(ctx),
    snapshots: createSnapshotsRepo(ctx),
    nativeServices: createNativeServicesRepo(ctx),
    siteShares: createSiteSharesRepo(ctx),
    tunnelSecrets: createTunnelSecretsRepo(ctx),
    localS3Keys: createLocalS3KeysRepo(ctx),
    timeline: createTimelineRepo(ctx),
    notifications: createNotificationsRepo(ctx),
    egressLedger: createEgressLedgerRepo(ctx),
    programApprovals: createProgramApprovalsRepo(ctx),
    trackedProcesses: createTrackedProcessesRepo(ctx),
    pluginInstalls: createPluginInstallsRepo(ctx),
    pluginRegistryCache: createPluginRegistryCacheRepo(ctx),
    mcp: createMcpRepo(ctx),
    ai: createAiRepo(ctx),
    savedPathGrants: createSavedPathGrantsRepo(ctx),
    sqlFileGrants: createSqlFileGrantsRepo(ctx),
    reviewSessions: createReviewSessionsRepo(ctx),
    reviewResults: createReviewResultsRepo(ctx),
    reviewSubmissions: createReviewSubmissionsRepo(ctx),
    reviewCaptures: createReviewCapturesRepo(ctx),
    reviewFindings: createReviewFindingsRepo(ctx),
    reviewBrowseHosts: createReviewBrowseHostsRepo(ctx),
    reviewEvidence: createReviewEvidenceRepo(ctx),
    reviewNotes: createReviewNotesRepo(ctx),
    sync: createSyncRepo(ctx),
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  });
}
