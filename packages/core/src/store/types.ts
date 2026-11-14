import type {
  AccountAuth,
  AiProviderKind,
  AccountKind,
  CodeRunSummary,
  CodeScratchpad,
  CodeScratchpadDraft,
  CodeScratchpadPatch,
  CodeScratchpadRef,
  ComparisonStatus,
  ConnectionConfig,
  ConnectionGroup,
  DeployMigrations,
  DeployRun,
  DeployTimelineGate,
  Draft,
  HistoryEntry,
  HistoryQuery,
  KnownHost,
  McpSource,
  ProjectEnvironment,
  ProjectFacts,
  ProjectFile,
  ProjectLinkRef,
  RepoRef,
  BrowserHost,
  ReviewCapture,
  ReviewCaptureSummary,
  ReviewFinding,
  ReviewFindingSummary,
  ReviewChecklistStep,
  ReviewEnvironment,
  ReviewEvidence,
  ExploreState,
  ReviewNote,
  ReviewRole,
  ReviewSessionState,
  ReviewSubmission,
  ReviewTarget,
  RowsDiff,
  SavedQuery,
  SavedQueryFolder,
  SecretKey,
  Server,
  ServerDraft,
  ServerJob,
  ServerJobState,
  ServerJobSummary,
  ApprovalContext,
  DeployRungInfo,
  ProvisionModuleId,
  ProvisionRun,
  ProvisionRunState,
  ProvisionRunSummary,
  ServerChangeRequest,
  ServerAudit,
  MonitorAlert,
  MonitorLogKind,
  MonitorRuleId,
  MonitorWebhookFormat,
  ServerSecretKey,
  NativeServiceKind,
  SessionChecklist,
  SettingKey,
  Settings,
  ShareKind,
  SiteBranch,
  SiteImage,
  StepResult,
  SubmitPreview,
  SubmitRecord,
  SuiteNotification,
  SystemChangeKind,
  SystemMechanism,
  SystemStep,
  TimelineEvent,
  TUNNEL_KINDS,
  TimelineFilter,
  TimelineRetention,
  WorkspaceState,
  SmokeRun,
  SmokeRunSummary,
  SyncEntityKind,
  SyncScope,
  SyncSecretsMode,
  PluginClaims,
  PluginPublisher,
} from '@suite/contracts';
import type { LedgerRow, LedgerUse } from '@suite/egress';

/** Cloud tunnels plan §3.4.1: what started a tracked child process. */
export type TrackedProcessKind = 'cloudTunnel' | 'externalDriver';

/**
 * Cloud tunnels plan §3.4.1: a child process the core started and must not outlive (a cloud tunnel's tool, an external
 * driver's host). `program` and `startedAt` are what `processIdentity` (jobs/identity.ts) read for the pid once it ran,
 * so the next start kills the pid only while it is still that process.
 */
export interface TrackedProcess {
  kind: TrackedProcessKind;
  /** Who started it, e.g. `cloudTunnel:<connectionId>`. */
  owner: string;
  pid: number;
  program: string;
  /** ISO. */
  startedAt: string;
}

/** The `tracked_processes` rows (`AppStore['trackedProcesses']`). */
export interface TrackedProcesses {
  /** Adds the row, or replaces the one for its owner and pid. */
  add(row: TrackedProcess): void;
  /** Removing a row that isn't there is a no-op. */
  remove(owner: string, pid: number): void;
  /** By owner, then pid. */
  list(): TrackedProcess[];
  clear(): void;
}

/**
 * WP 5.2 plan §3.11: an installed driver version. A version with no record never runs. `keyId` is the key that signed
 * the registry list it came from; it and `publisher` are null for a file.
 */
export interface PluginInstallRecord {
  driverId: string;
  version: string;
  manifestSha256: string;
  archiveSha256: string;
  source: 'registry' | 'file';
  keyId: string | null;
  publisher: PluginPublisher | null;
  /** The publisher's GitHub account id, from the registry's list (review of #525, L2): an update must keep it. */
  publisherGithubId?: number | null;
  claims: PluginClaims;
  /** ISO. */
  installedAt: string;
}

/** The `plugin_installs` rows (`AppStore['pluginInstalls']`). */
export interface PluginInstalls {
  /** By driver id, then version; a row whose publisher or claims no longer parse is skipped. */
  list(): PluginInstallRecord[];
  get(driverId: string, version: string): PluginInstallRecord | null;
  /** Adds the record, or replaces the one for its driver and version. */
  put(record: PluginInstallRecord): void;
  /** Deleting a record that isn't there is a no-op. */
  delete(driverId: string, version: string): void;
  /** Every version of the driver. */
  deleteDriver(driverId: string): void;
}

/**
 * WP 5.2 plan §3.11: the last good signed registry list, as fetched. `sequence` (1 to 2^31) is the high-water mark and
 * ignores `url`, so a mirror can't replay an older list (briefs/plugin-manager-plan.md change 2).
 */
export interface PluginRegistryCacheRow {
  url: string;
  /** registry.json's bytes: the index text and its signature. */
  registryBytes: Uint8Array;
  /** The key that signed it; a revoked or unknown key drops the row, mark and all. */
  keyId: string;
  sequence: number;
  /** ISO. */
  fetchedAt: string;
}

/** The single `plugin_registry_cache` row (`AppStore['pluginRegistryCache']`). */
export interface PluginRegistryCache {
  get(): PluginRegistryCacheRow | null;
  /** Replaces the row; throws for a sequence outside 1 to 2^31. */
  put(row: PluginRegistryCacheRow): void;
  clear(): void;
}

/**
 * ROB-89: a SQL file the user chose in main's open or save dialog (or the OS opened with the app), by its real path.
 * sqlFiles.* touch only these (files/grants.ts).
 */
export interface SqlFileGrant {
  /** The real path (symlinks resolved) when it was chosen. */
  path: string;
  /** Its folder's identity (files/identity.ts); null when none was known. */
  folderId: string | null;
  /** When it was chosen, read or written last (ISO). */
  openedAt: string;
}

/** ROB-121: what a saved path is for. */
export type SavedPathKind = 'database' | 'key' | 'project' | 'sync';

/**
 * ROB-121: a database file, key or project folder the user chose in main's native dialog (or that a saved connection
 * or project held before the grants existed). The core checks a saved path against these before it reads or runs it.
 */
export interface SavedPathGrant {
  kind: SavedPathKind;
  /** The real path (symlinks resolved) when it was chosen. */
  path: string;
  /** The absolute path as picked (path.resolve): the text check that does no disk access, and the sweep, use it. */
  chosen: string;
  /** Its folder's identity (files/identity.ts); null when none was known. */
  folderId: string | null;
  /** When it was chosen (ISO). */
  chosenAt: string;
}

/** What the app store keeps of a Project (suite integration design §3.1); `missing` and the file state are live. */
export interface ProjectRecordData {
  name: string;
  color: string | null;
  /** The local copy: the Project's environments without a valid project file. */
  environments: ProjectEnvironment[];
  detected: ProjectFacts;
  /** The last project file that parsed and validated, kept for when the file turns invalid. */
  lastGoodFile: ProjectFile | null;
}

export interface ProjectRecord {
  id: string;
  rootPath: string;
  createdAt: string;
  data: ProjectRecordData;
}

/**
 * A Server's secret as the core keeps it: a login's (ServerSecretKey, which a prompt can name), or a heartbeat's URL
 * (deploy Phase 4 plan §3.5) and the digest of the one its last succeeded job wrote (review of #416), or the monitor
 * watcher's webhook URL and e-mail address (monitor applet design §4.16, 2.61.0), which only the core reads and no
 * prompt or window ever names.
 */
export type ServerStoreSecretKey =
  ServerSecretKey | `heartbeat:${string}` | `heartbeat-applied:${string}` | 'monitorWebhook' | 'monitorEmail';

/** B8 (WP 13.25): the S3 service's key pair; the access key id is no secret, the secret key is main's ciphertext. */
export interface LocalS3KeysRow {
  accessKeyId: string;
  secret: StoredSecret;
}

/** A stored secret: ciphertext only, encrypted through main (spec 01 §4.7). */
export interface StoredSecret {
  ciphertext: string;
  backend: string;
}

/**
 * A site's switch and preferred port for one process (local sites design §4.4); with `run`, the user's own command for
 * that key (a personal process, §10.1), which takes a port when `port` is true.
 */
export interface SiteProcessSetting {
  enabled: boolean;
  /** Handed out once from sites.basePort; null for a process that takes no port. */
  preferredPort: number | null;
  run?: string[];
  port?: boolean;
}

/**
 * A site's personal record (local sites design §4.4). What the folder says (kind, docroot, processes) is detected
 * again on every read; the record keeps only the user's choices. `branch` is Phase 2's (§9.3).
 */
export interface SiteRecord {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  projectId: string | null;
  environmentKey: string | null;
  phpSetting: string;
  processes: Record<string, SiteProcessSetting>;
  branch: SiteBranch | null;
  /** 2.73.0: an image site's image, and how the core reaches it; absent or null for any other site. */
  image?: SiteImageRecord | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * An image site's image (review Phase 3 plan §3.5): the contract's `SiteImage`, and what the core keeps to reach it,
 * never shown: its name under the main site (`pr-<n>-image`), that site, its container and its port on 127.0.0.1.
 */
export interface SiteImageRecord extends SiteImage {
  slug: string;
  mainSiteId: string;
  container: string;
  hostPort: number;
}

export type SiteRecordDraft = Omit<SiteRecord, 'id' | 'createdAt' | 'updatedAt'>;
export type SiteRecordPatch = Partial<
  Pick<SiteRecord, 'name' | 'slug' | 'environmentKey' | 'phpSetting' | 'processes' | 'branch' | 'image'>
>;

/** Sites Phase 3 plan §3.2.3: the one local CA. The intermediate's key only as ciphertext; the root's is never kept. */
export interface SiteCaRow {
  rootPem: string;
  intermediatePem: string;
  intermediateKey: StoredSecret;
  /** The root's SHA-256, lowercase hex. */
  fingerprint: string;
  createdAt: string;
}

/** §3.2.5: a step as it was applied, with the SHA-256 of the file it wrote. */
export type RecordedSystemStep = SystemStep & { sha256?: string };

export interface SystemChangeDetails {
  names?: string[];
  fingerprint?: string;
  serial?: string;
  /** The root's SHA-1 (upper-case hex): what macOS's security names a certificate by. */
  sha1?: string;
  /** The NSS databases the CA was added to. */
  nss?: string[];
  /** The sysctl value before the change. */
  previous?: number;
  /** The hosts block went after a line ending {brand} added (the file had none at its end): Undo removes it too. */
  addedNewline?: boolean;
  /** The port the resolver points at: the responder's, which may differ from `sites.dnsPort` set since. */
  dnsPort?: number;
}

/** §3.2.5: an applied system change, so Undo removes exactly what {brand} wrote. */
export interface SystemChangeRow {
  kind: SystemChangeKind;
  mechanism: SystemMechanism;
  steps: RecordedSystemStep[];
  details: SystemChangeDetails;
  appliedAt: string;
}

/** §3.3: a native service instance; pid, startedAt and program while it runs. */
export interface NativeServiceRow {
  id: string;
  kind: NativeServiceKind;
  line: string;
  version: string;
  port: number;
  /** The web UI's advertised port, which the router serves; null for a kind without one. */
  uiPort: number | null;
  /** #886's follow-up: the loopback port the UI listens on behind the router; null before its first start since. */
  uiTarget: number | null;
  pid: number | null;
  startedAt: string | null;
  program: string | null;
  stopRequested: boolean;
  createdAt: string;
}

/**
 * Capture and snapshot design §11 (WP 13.19a): a snapshot's record. `file` for the `file` and `dump` methods, under
 * <dataDir>/snapshots/; `serverName` for `template`, the database {brand} made on the connection's server. `bytes` null
 * while a template copy is being made.
 */
export interface SnapshotRow {
  id: string;
  kind: 'restorable' | 'rows';
  engine: string;
  connectionId: string;
  database: string;
  method: 'file' | 'dump' | 'template';
  file: string | null;
  serverName: string | null;
  label: string | null;
  origin: 'user' | 'seeded' | 'beforeMigrate' | 'step';
  siteId: string | null;
  bytes: number | null;
  createdAt: string;
}

/** §3.4: a share running now; a tunnel's pid, startedAt and program (none for LAN). */
export interface SiteShareRow {
  id: string;
  siteId: string;
  kind: ShareKind;
  pid: number | null;
  startedAt: string | null;
  program: string | null;
  expiresAt: string;
}

export type TunnelProvider = (typeof TUNNEL_KINDS)[number];

/** A process the core started and still runs (§5.3): what re-adoption and orphan clean-up read at the next start. */
export interface SiteProcessRow {
  siteId: string;
  processKey: string;
  pid: number;
  /** When it was spawned (ISO). */
  startedAt: string;
  /** The program as the OS names it (identity.ts); '' until it was read. */
  program: string;
  port: number | null;
  logPath: string;
  /** A quit asked it to stop: the next start stops it if it still runs. */
  stopRequested: boolean;
}

/**
 * Review design §3.3: a saved code-host sign-in. Its tokens are in `accountSecrets`; the renderer's Account view adds
 * `memoryOnly` (always false here: memory-only sign-ins are never stored).
 */
export interface StoredAccount {
  id: string;
  kind: AccountKind;
  host: string;
  login: string;
  name: string | null;
  auth: AccountAuth;
  /** The GitHub App's client ID the device flow used: refreshing needs it. Null for a token. */
  clientId: string | null;
  accessExpiresAt: string | null;
  refreshExpiresAt: string | null;
  state: 'ok' | 'expired';
  createdAt: string;
}

export type AccountSecretKey = 'accessToken' | 'refreshToken';

/** One string per scratchpad, for comparing and grouping refs. */
export const scratchpadKey = (ref: CodeScratchpadRef): string =>
  ref.source === 'personal' ? `personal:${ref.scratchpadId}` : `shared:${ref.projectId}:${ref.fileName}`;

/** A stored code run (query-lens design §6.1). The store keeps `snapshot` as given: the caller compresses it. */
export interface CodeRunRow {
  runId: string;
  scratchpad: CodeScratchpadRef;
  summary: CodeRunSummary;
  code: string;
  snapshot: Buffer;
}

/** A step a review session snapshotted: its checklist's, or one the tester added (`extra`, after the checklist's). */
export interface ReviewStepRow extends Omit<ReviewChecklistStep, 'roles'> {
  /** Review Phase 3 plan §3.2.3; absent in an earlier session's steps, which are for everyone. */
  roles?: ReviewChecklistStep['roles'];
  addedByTester: boolean;
  extra: boolean;
  // Review Phase 2 plan §3.1 and §3.6; absent in a Phase 1 session's steps.
  fromPullRequest?: boolean;
  /** Update marked it: its result at the older commit is `previous`, and it waits to be tested again. */
  retest?: boolean;
  /** Its result at the commit Update started from; cleared once the tester sets the step again. */
  previous?: { sha: string; result: StepResult; note: string } | null;
  /** Review Phase 3 plan §3.2.4: a tester's step added from an AI suggestion. */
  suggested?: boolean;
}

/**
 * Review design §3.3: a test session as the store keeps it. Its results and submissions are rows of their own, so a
 * result is written without rewriting the session.
 */
export interface ReviewSessionRow {
  id: string;
  repository: RepoRef;
  number: number;
  title: string;
  author: string;
  mine: boolean;
  baseRef: string;
  testedSha: string;
  headSha: string;
  checklist: SessionChecklist;
  steps: ReviewStepRow[];
  target: ReviewTarget;
  environment: ReviewEnvironment;
  projectId: string | null;
  environmentKey: string | null;
  state: ReviewSessionState;
  /** When its pull request was first seen closed (it is pruned 90 days later); null while it is open. */
  closedAt: string | null;
  // Review Phase 2 plan §3.1–§3.3 (migration 017):
  /** The pull request's base as last seen; null until read since the session started (so `baseRef`). */
  currentBaseRef: string | null;
  /** The session Update started this one from, at which commit, and what the comparison found. */
  updatedFrom: { sessionId: string; sha: string; comparison: ComparisonStatus } | null;
  /** The head, the base and the merge the watcher already notified about, so a restart doesn't repeat them. */
  notifiedSha: string | null;
  notifiedBase: string | null;
  notifiedMerged: boolean;
  // Review Phase 3 plan §3.2.1 and §3.2.3 (migration 024):
  /** Whose steps the session kept (stepsForMode). */
  mode: ReviewRole;
  /** How many of its checklist's steps the mode left out: a sign-off then posts no check run or status. */
  leftOut: number;
  /** An exploratory session's charter and timer; null for a checklist session. */
  explore: ExploreState | null;
  createdAt: string;
  updatedAt: string;
}

/** Review Phase 3 plan §3.2.1: a note of an exploratory session, as the contract has it. */
export type ReviewNoteRow = ReviewNote;

/**
 * A screenshot (review Phase 2 plan §3.4): the contract's ReviewEvidence (with `sha`, the commit the session tested
 * when it was added) and the SHA-256 of the stored, metadata-free file.
 */
export interface ReviewEvidenceRow extends ReviewEvidence {
  sha256: string;
}

export interface ReviewResultRow {
  stepId: string;
  result: StepResult | null;
  note: string;
  updatedAt: string;
}

/** Exactly what a sign-off posts, kept with it so Retry the rest posts the same text after a restart. */
export interface ReviewPostedText {
  review: SubmitPreview['review'];
  record: SubmitRecord;
  comment: { body: string };
  /**
   * Review Phase 3 plan §3.3.5 (GitLab): the external status check answered, and whether the tester's approval is
   * withdrawn. Absent in what Phase 2 stored: none, and no.
   */
  externalCheck?: SubmitPreview['externalCheck'];
  unapprove?: boolean;
}

/** Review Phase 3 plan §3.1.7: a step's capture, with its counts and the bytes its JSON takes. */
export interface ReviewCaptureRow extends ReviewCapture {
  counts: ReviewCaptureSummary['counts'];
  bytes: number;
}

/** A capture without its entries, for lists. */
export const captureSummary = (row: Omit<ReviewCaptureRow, 'console' | 'network'>): ReviewCaptureSummary => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  evidenceId: row.evidenceId,
  sha: row.sha,
  url: row.url,
  counts: { ...row.counts },
  createdAt: row.createdAt,
  ...(row.side === undefined ? {} : { side: row.side }),
});

/** WP 14.14a: a finding, with what it holds counted (the list's summary) and the bytes its JSON takes. */
export interface ReviewFindingRow extends ReviewFinding {
  counts: ReviewFindingSummary['counts'];
  bytes: number;
}

/** A finding without what it copied, for lists. */
export const findingSummary = (
  row: Pick<
    ReviewFindingRow,
    | 'id'
    | 'sessionId'
    | 'stepId'
    | 'sha'
    | 'title'
    | 'counts'
    | 'evidenceId'
    | 'captureId'
    | 'posted'
    | 'createdAt'
  >,
): ReviewFindingSummary => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  sha: row.sha,
  title: row.title,
  counts: { ...row.counts },
  screenshot: row.evidenceId !== null,
  capture: row.captureId !== null,
  posted: row.posted.map((post) => ({ ...post })),
  createdAt: row.createdAt,
});

export interface ReviewSubmissionRow {
  submission: ReviewSubmission;
  posted: ReviewPostedText;
  /** The tester's summary as they typed it. */
  summary: string;
  /** The login it was posted as: only that account retries it, since the text says who tested. */
  login: string;
}

/**
 * Deploy applet design §3.9: one of this machine's deploy runs. The plan stays in the core's memory; the store keeps
 * its hash, its migrations (SQL text only: the deploy service drops the bindings) and the recipe the run resolved, as
 * JSON text.
 */
export interface StoredDeployRun {
  run: Omit<DeployRun, 'plan'>;
  planHash: string | null;
  migrations: DeployMigrations | null;
  recipe: string;
  /** The release gates the approval went on (WP 15.8), so a re-attached run's finish entry still records them. */
  gates?: DeployTimelineGate[];
}

/** Deploy Phase 2 plan §2 choice 8: a Server change job as this machine keeps it, with its run folder on the Server. */
export interface StoredServerJob {
  job: ServerJob;
  runDir: string;
}

/** The states of a job that hasn't ended: prune keeps them, and a restarted core re-attaches them. */
export const UNFINISHED_SERVER_JOB_STATES: readonly ServerJobState[] = [
  'running',
  'waitingGuard',
  'detached',
];

/** A job's line in the Server page's Activity. */
export const serverJobSummary = (job: ServerJob): ServerJobSummary => ({
  jobId: job.jobId,
  serverId: job.serverId,
  serverName: job.serverName,
  area: job.area,
  action: job.action,
  projectId: job.projectId,
  environmentKey: job.environmentKey,
  state: job.state,
  startedAt: job.startedAt,
  finishedAt: job.finishedAt,
  failedStep: job.failedStep,
  reverted: job.reverted,
});

/**
 * Deploy Phase 3 plan §3.3: one change set a provisioning run's approval covers, in run order. The run keeps its request
 * and SHA-256 of its operations as approved, never a file's text; `jobId` once its job started.
 */
export interface ProvisionRunItem {
  module: ProvisionModuleId;
  request: ServerChangeRequest;
  operationsHash: string;
  jobId: string | null;
  state: 'pending' | 'started' | 'succeeded' | 'skipped';
}

/** What a run's approval bound: the plan's hash, the approval, its context and rung, the Server as planned, the items. */
export interface ProvisionRunPlan {
  hash: string;
  approvalId: string;
  context: ApprovalContext;
  rung: DeployRungInfo;
  /** The Server as planned; `auth` since deploy Phase 3 PR 5 (a run stored before it is bound without). */
  binding: Pick<Server, 'host' | 'port' | 'user' | 'environment'> & Partial<Pick<Server, 'auth'>>;
  items: ProvisionRunItem[];
}

/** Deploy Phase 3 plan §3.3: a provisioning run as this machine keeps it. */
export interface StoredProvisionRun {
  run: ProvisionRun;
  plan: ProvisionRunPlan;
}

/** The states of a run that hasn't ended: prune keeps them, and a restarted core reads them as `detached`. */
export const UNFINISHED_PROVISION_RUN_STATES: readonly ProvisionRunState[] = [
  'running',
  'waitingGuard',
  'detached',
];

/** A run's line in the Server page's provisioning history. */
export const provisionRunSummary = (run: ProvisionRun): ProvisionRunSummary => ({
  provisionId: run.provisionId,
  serverId: run.serverId,
  serverName: run.serverName,
  projectId: run.projectId,
  environmentKey: run.environmentKey,
  state: run.state,
  currentModule: run.currentModule,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  failedModule: run.failedModule,
});

/** WP 5.20 plan §3.8: sync's one-row configuration. Held by the core, never in settings. */
export interface SyncConfigRecord {
  kind: 'folder' | 'git';
  path: string;
  scopes: SyncScope[];
  secrets: SyncSecretsMode;
  machineId: string;
  machineLabel: string;
  /** The passphrase sealed by main's safeStorage, or null (not set, or a weak keyring). */
  passphraseCiphertext: string | null;
  passphraseBackend: string | null;
  /** The manifest's pinned version and encryption hash (plan §3.3 "Pinning"), as the engine writes it. */
  manifestPin: string | null;
  /** A passphrase replace not yet finished (plan §3.3): resumed at the next start. */
  replacePending: string | null;
  lastSyncAt: string | null;
}

/** The base of one entity: what this computer and the folder last agreed on (plan §3.5). */
export interface SyncEntityRecord {
  kind: SyncEntityKind;
  id: string;
  baseHash: string | null;
  /** The folder's `modifiedAt` at the base, to tell a late cloud overwrite from an edit (briefs/sync-plan.md change 7). */
  baseModifiedAt: string | null;
  /** Whether this computer wrote the base. */
  baseOurs: boolean;
  localChangedAt: string | null;
  /** A folder version the user chose to keep this computer's over, not offered again. */
  ignoredHash: string | null;
}

/** One review-list item; `data` is the engine's JSON for it. */
export interface SyncItemRecord {
  id: string;
  type: 'conflict' | 'held';
  kind: SyncEntityKind;
  entityId: string;
  data: string;
  at: string;
}

/** What a write changed, for the change hook (plan §3.8). */
export type StoreChange =
  'connections' | 'groups' | 'secrets' | 'savedQueries' | 'savedQueryFolders' | 'settings';

/** Items the review list keeps; adding past it drops the oldest. */
export const SYNC_ITEMS_KEPT = 200;

/**
 * The app database (spec 02 §6.1, 01 §4.6). Synchronous: it runs on the core's main thread, and every call must
 * finish in under 5 ms at p95 (full-text history search: 50 ms). WP 1.7 implements it on SQLite; `memory.ts` is a
 * complete in-memory version for tests.
 */
/** Monitor applet design §4.12: what a watched Server keeps across Delete local data and a later Watch. */
export interface MonitorServerPrefs {
  /** The record of the same machine whose login reads (monitor.servers.setLogin); null: this record's own. */
  loginServerId: string | null;
  /** Units the user pinned: watched, and listed even when fine. */
  pinnedUnits: string[];
  /** Log sources turned off. */
  disabledSources: string[];
  /** File sources the user added by path, read as the login only. */
  addedSources: { id: string; path: string; kind: MonitorLogKind }[];
  /** A rule switched for this Server; absent, the setting `monitor.rules` decides. */
  rules: Partial<Record<Exclude<MonitorRuleId, 'hostKeyChanged'>, boolean>>;
  /** The monitor watcher's webhook body (§4.10), set with its URL, which the Server's secrets keep; absent: none. */
  webhookFormat?: MonitorWebhookFormat;
}

export interface MonitorServerRecord {
  serverId: string;
  watching: boolean;
  addedAt: string;
  mutedUntil: string | null; // a time, 'forever', or null
  prefs: MonitorServerPrefs;
}

/** An alert as stored: the contract's, without `muted` (its Server's mute decides), with what the rules keep. */
export interface MonitorAlertRecord extends Omit<MonitorAlert, 'muted'> {
  notifiedAt: string | null;
  /** Names and counts that escalation compares (≤ 4 KiB as JSON). */
  data: Record<string, unknown>;
}

export interface MonitorAlertOpen {
  serverId: string;
  ruleId: MonitorRuleId;
  subject: string | null;
  severity: MonitorAlert['severity'];
  title: string;
  body: string;
  data: Record<string, unknown>;
  openedAt: string;
}

export type MonitorAlertPatch = Partial<
  Pick<
    MonitorAlertRecord,
    | 'severity'
    | 'state'
    | 'title'
    | 'body'
    | 'resolvedAt'
    | 'notifiedAt'
    | 'snoozedUntil'
    | 'data'
    | 'sentByWatcher'
  >
> & { changedAt: string };

export interface AppStore {
  connections: {
    list(): ConnectionConfig[];
    get(id: string): ConnectionConfig | null;
    save(config: Omit<ConnectionConfig, 'storedSecrets'>): ConnectionConfig;
    delete(id: string): void;
    /** Sets lastUsedAt. */
    touch(id: string): void;
    move(items: { id: string; groupId: string | null; order: number }[]): void;
  };
  groups: {
    list(): ConnectionGroup[];
    save(group: ConnectionGroup): ConnectionGroup;
    delete(id: string, moveChildrenTo: string | null): void;
    reorder(items: { id: string; parentId: string | null; order: number }[]): void;
  };
  secrets: {
    get(connectionId: string, key: SecretKey): { ciphertext: string; backend: string } | null;
    set(connectionId: string, key: SecretKey, value: { ciphertext: string; backend: string } | null): void;
    keys(connectionId: string): SecretKey[];
    deleteAll(connectionId: string): void;
    copy(fromConnectionId: string, toConnectionId: string): void;
  };
  knownHosts: {
    list(): KnownHost[];
    find(host: string, port: number): KnownHost[];
    add(entry: Omit<KnownHost, 'id' | 'addedAt' | 'source'>): KnownHost;
    remove(id: string): void;
  };
  history: {
    add(entry: Omit<HistoryEntry, 'id'>): void;
    search(query: HistoryQuery): HistoryEntry[];
    delete(ids: string[]): void;
    clear(connectionId?: string): void;
    /** Returns how many entries were removed. 0 in a policy field means "no limit". */
    prune(policy: { maxEntries: number; retentionDays: number }): number;
  };
  savedQueries: {
    list(): { queries: SavedQuery[]; folders: SavedQueryFolder[] };
    save(query: SavedQuery): SavedQuery;
    delete(id: string): void;
    saveFolder(folder: SavedQueryFolder): SavedQueryFolder;
    deleteFolder(id: string): void;
    move(items: { id: string; folderId: string | null; order: number }[]): void;
  };
  workspace: {
    load(windowId: string): WorkspaceState | null;
    save(state: WorkspaceState): void;
    listWindows(): string[];
    deleteWindow(windowId: string): void;
  };
  drafts: { get(tabId: string): Draft | null; save(draft: Draft): void; delete(tabId: string): void };
  settings: {
    get(): Settings;
    set(key: SettingKey, value: unknown): Settings;
    reset(keys?: SettingKey[]): Settings;
  };
  uiState: { get(key: string): unknown; set(key: string, value: unknown): void };
  /** Suite integration design §3.1. `rootPath` is unique: inserting or moving onto a taken one throws PROJECT_FOLDER_TAKEN. */
  projects: {
    list(): ProjectRecord[];
    get(id: string): ProjectRecord | null;
    byRoot(rootPath: string): ProjectRecord | null;
    insert(record: Omit<ProjectRecord, 'id' | 'createdAt'>): ProjectRecord;
    /** Throws NOT_FOUND for an unknown id. */
    update(id: string, patch: Partial<ProjectRecordData> & { rootPath?: string }): ProjectRecord;
    /** Also removes the Project's links. */
    remove(id: string): void;
  };
  /** Suite integration design §3.4. Targets aren't foreign keys: their owning services remove links to deleted targets. */
  projectLinks: {
    /** Oldest first. */
    forProject(projectId: string, environmentKey?: string): ProjectLinkRef[];
    forTarget(applet: string, kind: string, targetId: string): ProjectLinkRef[];
    /** Every distinct target id linked with this applet and kind. */
    targets(applet: string, kind: string): string[];
    /** Adding a link that exists is a no-op. */
    add(ref: ProjectLinkRef): void;
    remove(ref: ProjectLinkRef): void;
    /** Removes every link to the target; returns the ids of the Projects that had one. */
    removeTarget(applet: string, kind: string, targetId: string): string[];
    removeEnvironment(projectId: string, environmentKey: string): void;
  };
  /** Suite integration design §3.5. Ordered by name. */
  servers: {
    list(): Server[];
    get(id: string): Server | null;
    insert(draft: ServerDraft): Server;
    /** Throws NOT_FOUND for an unknown id. */
    update(id: string, draft: ServerDraft): Server;
    /** Also removes the Server's secrets. */
    remove(id: string): void;
  };
  serverSecrets: {
    get(serverId: string, key: ServerStoreSecretKey): StoredSecret | null;
    set(serverId: string, key: ServerStoreSecretKey, value: StoredSecret | null): void;
    /** The Server's keys that start with `prefix`, in order. */
    keys(serverId: string, prefix: string): ServerStoreSecretKey[];
    removeAll(serverId: string): void;
  };
  /** Review design §3.3: code-host sign-ins, one per kind and host. */
  accounts: {
    list(): StoredAccount[];
    get(id: string): StoredAccount | null;
    /** Saves `account`, first removing (with its secrets) any other account of the same kind and host. */
    put(account: StoredAccount): void;
    /** Throws NOT_FOUND for an unknown id. */
    update(
      id: string,
      patch: Partial<
        Pick<StoredAccount, 'login' | 'name' | 'accessExpiresAt' | 'refreshExpiresAt' | 'state'>
      >,
    ): StoredAccount;
    /** Also removes the account's secrets. */
    remove(id: string): void;
  };
  /** Ciphertext only, keyed by (accountId, key); rows go with their account. */
  accountSecrets: {
    get(accountId: string, key: AccountSecretKey): StoredSecret | null;
    set(accountId: string, key: AccountSecretKey, value: StoredSecret | null): void;
  };
  /**
   * Deploy applet design §3.9: this machine's deploy runs, newest first by start time (then by when they were put).
   * Removing a Project removes its runs; removing a Server keeps them with `serverId` null.
   */
  deployRuns: {
    /** Inserts the run, or replaces the one with its deployId. The Project must exist. */
    put(row: StoredDeployRun): void;
    get(deployId: string): StoredDeployRun | null;
    /**
     * Up to `limit` of the Project's runs (one environment's, when given), after the run `after`; `more` when others
     * follow. Null when `after` isn't one of those runs (pruned, or another list's).
     */
    list(
      projectId: string,
      page: { environmentKey?: string; after?: string; limit: number },
    ): { runs: StoredDeployRun[]; more: boolean } | null;
    /** Every run that isn't in a final state (DEPLOY_FINAL_STATES), oldest first. */
    unfinished(): StoredDeployRun[];
    /** The environment's newest deploy (not rollback) that succeeded. */
    lastSucceeded(projectId: string, environmentKey: string): StoredDeployRun | null;
    /** Keeps the Project's newest `keep` runs, and every unfinished one; returns how many went. */
    prune(projectId: string, keep: number): number;
    /** Deploy Phase 2 plan §3.9: the newest `limit` runs across Projects, for Home. */
    recent(limit: number): StoredDeployRun[];
  };
  /**
   * Deploy Phase 4 plan §3.1.2 (DEPLOY-38): a deploy's smoke runs, newest first by start time (then by when they were
   * put). A run goes with its deploy run.
   */
  deploySmokeRuns: {
    /** Inserts the run, or replaces the one with its smokeRunId. Its deploy run must exist. */
    put(run: SmokeRun): void;
    get(smokeRunId: string): SmokeRun | null;
    /** The environment's newest `limit` runs, without their checks. */
    list(projectId: string, environmentKey: string, limit: number): SmokeRunSummary[];
    /** Keeps the environment's newest `keep` runs; returns how many went. */
    prune(projectId: string, environmentKey: string, keep: number): number;
  };
  /**
   * Deploy Phase 2 plan §2 choice 8: this machine's Server change jobs, newest first by start time (then by when they
   * were put). Removing a Server removes its jobs; a job keeps its Project's id once the Project is gone.
   */
  serverJobs: {
    /** Inserts the job, or replaces the one with its jobId. The Server must exist. */
    put(row: StoredServerJob): void;
    get(jobId: string): StoredServerJob | null;
    /**
     * Up to `limit` of the Server's jobs after the job `after`, as summaries; `more` when others follow. Null when
     * `after` isn't one of the Server's jobs (pruned, or another Server's).
     */
    list(
      serverId: string,
      page: { after?: string; limit: number },
    ): { jobs: ServerJobSummary[]; more: boolean } | null;
    /** Every job that isn't finished (running, waitingGuard or detached), oldest first. */
    unfinished(): StoredServerJob[];
    /** Keeps the Server's newest `keep` jobs, and every unfinished one; returns how many went. */
    prune(serverId: string, keep: number): number;
  };
  /**
   * Deploy Phase 3 plan §3.3: this machine's provisioning runs, newest first by start time (then by when they were
   * put). Removing a Server removes its runs, as its jobs; a run keeps its Project's id once the Project is gone.
   */
  provisionRuns: {
    /** Inserts the run, or replaces the one with its provisionId. The Server must exist. */
    put(row: StoredProvisionRun): void;
    get(provisionId: string): StoredProvisionRun | null;
    /**
     * Up to `limit` of the Server's runs after the run `after`, as summaries; `more` when others follow. Null when
     * `after` isn't one of the Server's runs (pruned, or another Server's).
     */
    list(
      serverId: string,
      page: { after?: string; limit: number },
    ): { runs: ProvisionRunSummary[]; more: boolean } | null;
    /** Every run that isn't finished (running, waitingGuard or detached), oldest first. */
    unfinished(): StoredProvisionRun[];
    /** Keeps the Server's newest `keep` runs, and every unfinished one; returns how many went. */
    prune(serverId: string, keep: number): number;
  };
  /** Deploy Phase 4 plan §3.3: each Server's last audit, replaced by the next. Removing a Server removes it. */
  serverAudits: {
    get(serverId: string): ServerAudit | null;
    /** Replaces the Server's audit. The Server must exist. */
    put(audit: ServerAudit): void;
  };
  /**
   * Monitor applet design §4.12 (WP 16.5): the watched Servers, one row per Server record, gone with its Server. A row
   * that stops watching keeps its prefs for a later Watch.
   */
  monitorServers: {
    /** Every row, watched or not, oldest first. */
    list(): MonitorServerRecord[];
    get(serverId: string): MonitorServerRecord | null;
    /** A new row with default prefs, or watching again with the prefs it kept. The Server must exist. */
    watch(serverId: string, at: string): MonitorServerRecord;
    /** Stops watching; prefs and alerts stay. NOT_FOUND for a Server with no row. */
    unwatch(serverId: string): void;
    /** NOT_FOUND for a Server with no row. */
    setMuted(serverId: string, until: string | null): void;
    /** NOT_FOUND for a Server with no row. */
    setPrefs(serverId: string, prefs: MonitorServerPrefs): MonitorServerRecord;
  };
  /**
   * §4.11: alerts keyed by (Server, rule, subject); at most one per key isn't resolved. They go with their Server's row.
   * Times are the caller's, so the rules run on its clock.
   */
  monitorAlerts: {
    get(alertId: string): MonitorAlertRecord | null;
    /** The alert of (Server, rule, subject) that isn't resolved, or null. */
    live(serverId: string, ruleId: MonitorRuleId, subject: string | null): MonitorAlertRecord | null;
    /** Opens a firing alert. INTERNAL when one is already live for its key, or the Server has no row. */
    open(input: MonitorAlertOpen): MonitorAlertRecord;
    /** Changes an alert and sets changedAt. NOT_FOUND for an unknown id. */
    update(alertId: string, patch: MonitorAlertPatch): MonitorAlertRecord;
    /**
     * Newest opened first. Without `serverId`, the alerts of watched Servers only. `before` is the last row of the
     * previous page; `more` says another page follows.
     */
    list(filter: {
      serverId?: string;
      state?: MonitorAlert['state'];
      limit: number;
      before?: { openedAt: string; alertId: string };
    }): { alerts: MonitorAlertRecord[]; more: boolean };
    /** Every alert of the Server that isn't resolved. */
    liveFor(serverId: string): MonitorAlertRecord[];
    /** Delete local data: every alert of the Server. Returns how many went. */
    removeForServer(serverId: string): number;
    /** Resolved alerts resolved before `before` (kept 90 days); returns how many went. */
    pruneResolved(before: string): number;
  };
  /** Run-code design §4. Removing a Project makes its scratchpads global (projectId and environmentKey null). */
  codeScratchpads: {
    /** projectId given: that Project's and the global ones; omitted: global only. Newest updatedAt first. */
    list(filter: { projectId?: string }): CodeScratchpad[];
    get(id: string): CodeScratchpad | null;
    insert(draft: CodeScratchpadDraft): CodeScratchpad;
    /** Throws NOT_FOUND for an unknown id; bumps updatedAt. */
    update(id: string, patch: CodeScratchpadPatch): CodeScratchpad;
    remove(id: string): void;
  };
  /**
   * Query-lens design §6.1: each scratchpad's run history, ordered by when runs were stored (`seq`). Deleting a
   * scratchpad deletes its runs; removing a Project deletes the runs of its shared files. The scratchpad or Project must
   * exist.
   */
  codeRuns: {
    insert(row: CodeRunRow): void;
    /** Newest first: up to `limit` runs older than `beforeSeq`; `nextSeq` continues, null at the end. */
    list(
      ref: CodeScratchpadRef,
      page: { beforeSeq?: number; limit: number },
    ): { runs: Array<{ seq: number; summary: CodeRunSummary }>; nextSeq: number | null };
    get(runId: string): (CodeRunRow & { seq: number }) | null;
    remove(runId: string): void;
    clear(ref: CodeScratchpadRef): void;
    /** Keeps the newest `keep` runs of `ref`, or of every scratchpad when `ref` is omitted; returns how many went. */
    pruneScratchpads(keep: number, ref?: CodeScratchpadRef): number;
    /** Deletes the oldest runs, across scratchpads, until the stored snapshots total at most `maxBytes`. */
    pruneTotal(maxBytes: number): number;
  };
  /**
   * Local sites design §4.4. Removing a Project keeps its sites (projectId and environmentKey become null); removing a
   * site removes its siteProcesses rows.
   */
  sites: {
    /** By name, then id. */
    list(): SiteRecord[];
    get(id: string): SiteRecord | null;
    /** The Project must exist. */
    insert(draft: SiteRecordDraft): SiteRecord;
    /** Throws NOT_FOUND for an unknown id; bumps updatedAt. */
    update(id: string, patch: SiteRecordPatch): SiteRecord;
    remove(id: string): void;
  };
  /** §5.3: what the core runs now, one row per site and process. */
  siteProcesses: {
    list(): SiteProcessRow[];
    /** Adds the row, or replaces the one for its site and process. The site must exist. */
    put(row: SiteProcessRow): void;
    remove(siteId: string, processKey: string): void;
    /** A quit: marks every row stopRequested. */
    requestStopAll(): void;
  };
  /** Sites Phase 3 plan §3.2.3: the local CA, at most one. */
  siteCa: {
    get(): SiteCaRow | null;
    /** Replaces the CA. */
    set(row: SiteCaRow): void;
    remove(): void;
  };
  /** §3.2.5: the applied system changes, one per kind. */
  siteSystemChanges: {
    /** By kind. */
    list(): SystemChangeRow[];
    get(kind: SystemChangeKind): SystemChangeRow | null;
    /** Adds the row, or replaces the one of its kind. */
    put(row: SystemChangeRow): void;
    remove(kind: SystemChangeKind): void;
  };
  /** Capture and snapshot design §11: snapshot records, by id. */
  snapshots: {
    /** By id. */
    list(): SnapshotRow[];
    get(id: string): SnapshotRow | null;
    /** Adds the row, or replaces the one with its id. */
    put(row: SnapshotRow): void;
    remove(id: string): void;
  };
  /** §3.3: native service instances. */
  nativeServices: {
    /** By id. */
    list(): NativeServiceRow[];
    /** Adds the row, or replaces the one with its id. */
    put(row: NativeServiceRow): void;
    remove(id: string): void;
  };
  /** §3.4: the shares running now. Removing a site removes its shares. */
  siteShares: {
    /** By id. */
    list(): SiteShareRow[];
    /** Adds the row, or replaces the one with its id. The site must exist. */
    put(row: SiteShareRow): void;
    remove(id: string): void;
  };
  /** §3.4: one tunnel token per provider, ciphertext only. */
  tunnelSecrets: {
    get(provider: TunnelProvider): StoredSecret | null;
    /** null removes it. */
    set(provider: TunnelProvider, value: StoredSecret | null): void;
  };
  /** B8 (WP 13.25): the S3 service's one key pair per computer, its secret key as ciphertext only. */
  localS3Keys: {
    get(): LocalS3KeysRow | null;
    /** Keeps the pair there is: only the first one made is ever stored. Returns the stored one. */
    create(row: LocalS3KeysRow): LocalS3KeysRow;
  };
  /** Suite principles §6: per Project, newest first. Removing a Project removes its events. */
  timeline: {
    /** The Project must exist. */
    append(event: TimelineEvent): void;
    /** Up to `limit` events older than the one at `before` (null: the newest); `lastSeq` continues, null at the end. */
    page(
      projectId: string,
      filter: TimelineFilter,
      before: number | null,
      limit: number,
    ): { events: TimelineEvent[]; lastSeq: number | null };
    /** Every matching event, for export; at most TIMELINE_EXPORT_MAX. */
    all(projectId: string, filter: TimelineFilter): TimelineEvent[];
    /** Drops the Project's events older than `days` before `now` and beyond the newest `maxEntries`; returns how many. */
    prune(projectId: string, policy: TimelineRetention, now: Date): number;
    projectsWithEvents(): string[];
  };
  /** Suite principles §7: the in-app list of finished jobs. */
  notifications: {
    /** Adds one and keeps only the newest `keep`. */
    add(notification: SuiteNotification, keep: number): void;
    /** Newest first. */
    list(): SuiteNotification[];
    /** Marks these read; every one without ids. Unknown ids are ignored. */
    markRead(ids?: string[]): void;
  };
  /** Suite principles §3.4: the Network ledger, written by the core's egress gate. */
  egressLedger: {
    /** Adds one use to its row: count or blocked goes up, firstSeen stays, lastUsed and reason follow the latest. */
    record(use: LedgerUse): void;
    /** Every row, by applet, host and port. */
    list(): LedgerRow[];
  };
  /** Cloud tunnels plan §3.4.1: the children to kill at the next start if the core didn't stop them. */
  trackedProcesses: TrackedProcesses;
  /** WP 5.2 plan §3.11: installed driver versions. Only the core writes them; no RPC method does. */
  pluginInstalls: PluginInstalls;
  /** WP 5.2 plan §3.11: the cached registry list and its high-water mark. */
  pluginRegistryCache: PluginRegistryCache;
  /**
   * Database 1.x amendment 2: programs the user approved in main's native dialog (pre-connect invocations, by
   * `invocationHash`; since ROB-121 also transfer tools, PHP and the editor command). Only the core adds one, after
   * the user chose Run; no RPC method writes it.
   */
  programApprovals: {
    has(hash: string): boolean;
    /** Adding a hash already approved is a no-op. */
    add(hash: string): void;
  };
  /**
   * WP 5.18 (plan §3.1.3–§3.1.4): the MCP bridge's switch and sources, and the connections agents may read. Only
   * mcp.* handlers write them; never settings, a connection or an import.
   */
  mcp: {
    state(): McpStateRecord;
    setEnabled(enabled: boolean): void;
    setSource(source: McpSource, enabled: boolean): void;
    /** Ordered by connection id. */
    access(): McpAccessRecord[];
    accessFor(connectionId: string): McpAccessRecord | null;
    /** Sets or replaces a connection's row, stamped now; throws NOT_FOUND for an unknown connection. */
    setAccess(access: Omit<McpAccessRecord, 'updatedAt'>): McpAccessRecord;
    /** Removing a row that isn't there is a no-op. */
    removeAccess(connectionId: string): void;
  };
  /**
   * WP 5.16 (plan §3.1.1): the AI switch, the providers, each provider's sealed key and the connections opted in. Only
   * ai.* handlers write them; never settings, a connection or an import.
   */
  ai: {
    state(): AiStateRecord;
    setEnabled(enabled: boolean): void;
    /** null: no default. Throws NOT_FOUND for an unknown provider. */
    setDefault(providerId: string | null): void;
    /** In the order they were added. */
    providers(): AiProviderRecord[];
    provider(id: string): AiProviderRecord | null;
    /** Adds the provider, or replaces the one with its id (keeping when it was added), stamped now. */
    saveProvider(provider: Omit<AiProviderRecord, 'createdAt' | 'updatedAt'>): AiProviderRecord;
    /** Removes it and its key; if it was the default, none is. Removing one that isn't there is a no-op. */
    removeProvider(id: string): void;
    /** The provider's key, ciphertext only. */
    secret(providerId: string): StoredSecret | null;
    /** null removes it. Throws NOT_FOUND for an unknown provider. */
    setSecret(providerId: string, value: StoredSecret | null): void;
    /** Ordered by connection id. */
    access(): AiAccessRecord[];
    accessFor(connectionId: string): AiAccessRecord | null;
    /** Sets or replaces a connection's row, stamped now; throws NOT_FOUND for an unknown connection. */
    setAccess(access: Omit<AiAccessRecord, 'updatedAt'>): AiAccessRecord;
    /** Removing a row that isn't there is a no-op. */
    removeAccess(connectionId: string): void;
  };
  /**
   * ROB-121: the saved paths the user chose, by kind and real path. Only the core writes them: main's grants over the
   * parent port, the one-time seed and the sweep. No RPC method does.
   */
  savedPathGrants: {
    /** The grants of `kind` for files named `name` (the real path's last segment), in any folder. */
    named(kind: SavedPathKind, name: string): SavedPathGrant[];
    all(): SavedPathGrant[];
    /** Adds a grant, or replaces the one for its kind and path. */
    put(grant: SavedPathGrant): void;
    remove(kind: SavedPathKind, path: string): void;
    /**
     * Fixes the one-time seed's list (ROB-121, the security review of #115): in one transaction, while the migration's
     * marker is there, stores `entries` (a kind and path once) and deletes the marker; returns whether it did. Every
     * later call, also after a restart, stores nothing and returns false.
     */
    snapshotSeed(entries: readonly { kind: SavedPathKind; path: string }[]): boolean;
    /** The seed's list as snapshotSeed stored it, in its order, less what removePendingSeed removed. */
    pendingSeed(): { kind: SavedPathKind; path: string }[];
    /** Removes one path from the seed's list (removing one not there is a no-op). */
    removePendingSeed(kind: SavedPathKind, path: string): void;
  };
  /**
   * ROB-89: the SQL files the user chose. Only the core writes them: main's grants over the parent port, and
   * sqlFiles.forget, which only removes.
   */
  sqlFileGrants: {
    /** The grants for files named `name` (the real path's last segment), in any folder. */
    named(name: string): SqlFileGrant[];
    /** Adds a grant, or replaces the one for its path. */
    put(grant: SqlFileGrant): void;
    /** Removes the grants opened before `before` (ISO); returns how many. */
    prune(before: string): number;
    /** Removes every grant whose path is not in `keep`. */
    retain(keep: readonly string[]): void;
  };
  /**
   * Review design §3.3: test sessions. A pull request has at most one session that isn't superseded; removing a
   * Project keeps its sessions (projectId and environmentKey become null).
   */
  reviewSessions: {
    /**
     * Stores a new session with its first `results`; with `supersedes`, marks that session superseded and moves its
     * evidence and notes to the new one, all in the same transaction. Refuses (INTERNAL) a second current session of
     * a pull request. The Project, when given, must exist.
     */
    insert(row: ReviewSessionRow, supersedes?: string, results?: readonly ReviewResultRow[]): void;
    get(id: string): ReviewSessionRow | null;
    /** The pull request's session that isn't superseded. */
    current(repository: RepoRef, number: number): ReviewSessionRow | null;
    /** Newest updatedAt first, at most `limit`. */
    list(filter: { repository?: RepoRef; state?: ReviewSessionState }, limit: number): ReviewSessionRow[];
    /** Throws NOT_FOUND for an unknown id. A session never becomes current again once superseded. */
    update(
      id: string,
      patch: Partial<
        Pick<
          ReviewSessionRow,
          | 'title'
          | 'headSha'
          | 'steps'
          | 'target'
          | 'environment'
          | 'state'
          | 'closedAt'
          | 'currentBaseRef'
          | 'notifiedSha'
          | 'notifiedBase'
          | 'notifiedMerged'
          | 'explore'
        >
      > & { updatedAt: string },
    ): void;
    /** Removes the session with its results and submissions; an unknown id is a no-op. */
    remove(id: string): void;
    /** Removes the sessions whose pull request closed before `before` (ISO), with their evidence; returns how many. */
    pruneClosed(before: string): number;
  };
  /** Review Phase 2 plan §3.4: each session's screenshots. Rows go with their session; their files are the caller's. */
  reviewEvidence: {
    /** NOT_FOUND for an unknown session; INTERNAL for an id already stored. */
    insert(row: ReviewEvidenceRow): void;
    /** Oldest first. */
    list(sessionId: string): ReviewEvidenceRow[];
    get(id: string): ReviewEvidenceRow | null;
    /** An unknown id is a no-op. */
    remove(id: string): void;
    /** Every row's bytes, across sessions: what the 2 GiB cap is checked against. */
    totalBytes(): number;
    /** The evidence of sessions whose pull request closed before `before` (ISO), for retention. */
    olderThan(before: string): ReviewEvidenceRow[];
    /** Of these ids (files found in the evidence folder), the ones no row has, in the order given: the sweep's. */
    orphans(ids: readonly string[]): string[];
  };
  /**
   * Review Phase 3 plan §3.2.1: an exploratory session's notes. They go with their session, move with it when it is
   * superseded, and lose their screenshot (evidenceId null) when it is removed.
   */
  reviewNotes: {
    /** NOT_FOUND for an unknown session; INTERNAL for an id already stored. */
    insert(row: ReviewNoteRow): void;
    /** Oldest first. */
    list(sessionId: string): ReviewNoteRow[];
    get(id: string): ReviewNoteRow | null;
    /** Its kind and text; NOT_FOUND for an unknown id. */
    update(row: ReviewNoteRow): void;
    /** An unknown id is a no-op. */
    remove(id: string): void;
  };
  /**
   * Review Phase 3 plan §3.1.7: the review window's captures. They go with their session, move with its evidence
   * when it is superseded, and lose their evidence id when the screenshot goes.
   */
  reviewCaptures: {
    /** NOT_FOUND for an unknown session; INTERNAL for an id already stored. */
    insert(row: ReviewCaptureRow): void;
    /** Oldest first. */
    list(sessionId: string): ReviewCaptureRow[];
    /** Oldest first, without their entries: what lists show, and what counts them. */
    summaries(sessionId: string): ReviewCaptureSummary[];
    get(id: string): ReviewCaptureRow | null;
    /** An unknown id is a no-op. */
    remove(id: string): void;
    /** Every capture's bytes, across sessions: they count toward the evidence total. */
    totalBytes(): number;
    /** Retention: removes the captures of sessions whose pull request closed before `before` (ISO); how many. */
    removeClosedBefore(before: string): number;
  };
  /**
   * WP 14.14a: findings, each a copy of its step's evidence. They go with their session, move with it when it is
   * superseded, and lose their screenshot's or capture's id when that goes.
   */
  reviewFindings: {
    /** NOT_FOUND for an unknown session; INTERNAL for an id already stored. */
    insert(row: ReviewFindingRow): void;
    /** Oldest first, without what they copied: what the list shows. */
    summaries(sessionId: string): ReviewFindingSummary[];
    get(id: string): ReviewFindingRow | null;
    count(sessionId: string): number;
    /** Records a post; NOT_FOUND for an unknown finding. */
    addPost(id: string, post: ReviewFindingRow['posted'][number]): void;
    /** An unknown id is a no-op. */
    remove(id: string): void;
    /** The step diff a finding keeps, by its id: snapshots' copy once the core restarted. */
    diff(diffId: string): RowsDiff | null;
    /** Every finding's bytes, across sessions: they count toward the evidence total. */
    totalBytes(): number;
    /** Retention: removes the findings of sessions whose pull request closed before `before` (ISO); how many. */
    removeClosedBefore(before: string): number;
  };
  /** Review Phase 3 plan §3.1.4: hosts the tester allowed for every review window of a repository. */
  reviewBrowseHosts: {
    /** Oldest first. */
    list(repository: RepoRef): BrowserHost[];
    /** A host already remembered is a no-op. */
    add(repository: RepoRef, host: BrowserHost, at: string): void;
    remove(repository: RepoRef, host: BrowserHost): void;
  };
  /** A result and a note per step of a session; they go with their session. */
  reviewResults: {
    list(sessionId: string): ReviewResultRow[];
    /** Sets one step's result, and its note when given (else the note stays). The session must exist. */
    set(
      sessionId: string,
      stepId: string,
      result: StepResult | null,
      note: string | undefined,
      at: string,
    ): void;
    /** Drops the results of steps not in `stepIds`. */
    retain(sessionId: string, stepIds: readonly string[]): void;
  };
  /** Each sign-off of a session, with what it posts; they go with their session. */
  reviewSubmissions: {
    /** Oldest first. */
    list(sessionId: string): ReviewSubmissionRow[];
    get(id: string): ReviewSubmissionRow | null;
    /** The session must exist. */
    insert(row: ReviewSubmissionRow): void;
    /** Records what has been posted so far; throws NOT_FOUND for an unknown id. */
    update(submission: ReviewSubmission): void;
  };
  /** WP 5.20 plan §3.8: sync's configuration, entity bases and review list. */
  sync: {
    config: { get(): SyncConfigRecord | null; set(config: SyncConfigRecord): void; clear(): void };
    entities: {
      get(kind: SyncEntityKind, id: string): SyncEntityRecord | null;
      all(): SyncEntityRecord[];
      set(entity: SyncEntityRecord): void;
      delete(kind: SyncEntityKind, id: string): void;
      clear(): void;
    };
    /** Oldest first; at most SYNC_ITEMS_KEPT. */
    items: {
      list(): SyncItemRecord[];
      add(item: SyncItemRecord): void;
      remove(ids: string[]): void;
      clear(): void;
    };
    /** Every sync row: `sync.disable`. */
    clear(): void;
  };
  /**
   * WP 5.20 plan §3.8: calls `listener` after each write of connections, groups, their secrets, saved queries, their
   * folders or settings, whoever wrote; never for `connections.touch` or a write that failed. Returns the unsubscribe.
   */
  onChange(listener: (what: StoreChange) => void): () => void;
  close(): void;
}

/** The MCP bridge's switch and the sources agents may read besides connections (WP 5.18). */
export interface McpStateRecord {
  enabled: boolean;
  sources: Record<McpSource, boolean>;
}

/**
 * A connection agents may read (WP 5.18 plan §3.1.4). `confirmedProtected`: read was turned on with the connection's
 * name typed while it was protected; one that became protected since needs confirming again.
 */
export interface McpAccessRecord {
  connectionId: string;
  writes: boolean;
  confirmedProtected: boolean;
  updatedAt: string;
}

/** The AI switch and the default provider (WP 5.16). */
export interface AiStateRecord {
  enabled: boolean;
  defaultProviderId: string | null;
}

/** An AI provider as the core keeps it (WP 5.16 plan §3.1.1): never its key, which is `ai.secret`. */
export interface AiProviderRecord {
  id: string;
  kind: AiProviderKind;
  name: string;
  /** Normalised as saved: no trailing `/`. */
  baseUrl: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A connection opted in to AI (WP 5.16 plan §3.3.1). `confirmedProtected`: the opt-in was typed while the connection
 * was protected; one that became protected since needs confirming again.
 */
export interface AiAccessRecord {
  connectionId: string;
  confirmedProtected: boolean;
  updatedAt: string;
}

/** The most events one timeline export writes. */
export const TIMELINE_EXPORT_MAX = 100_000;
