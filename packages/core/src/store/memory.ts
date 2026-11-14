import path from 'node:path';

import {
  DEPLOY_FINAL_STATES,
  defaultSettings,
  type CodeScratchpad,
  type CodeScratchpadRef,
  suiteError,
  parseSettingValue,
  type ConnectionConfig,
  type ConnectionGroup,
  type Draft,
  type HistoryEntry,
  type KnownHost,
  type ProjectLinkRef,
  type RepoRef,
  type SavedQuery,
  type SavedQueryFolder,
  type SecretKey,
  type Server,
  type ServerAudit,
  type ServerDraft,
  type Settings,
  type SuiteNotification,
  type TimelineEvent,
  type TimelineFilter,
  type WorkspaceState,
  type SmokeRun,
} from '@suite/contracts';
import { memoryLedgerSink, sourceKey } from '@suite/egress';
import { v7 as uuidv7 } from 'uuid';

import { folderTaken, notFound } from './errors';
import { definedOnly } from './patch';
import { withChangeHook } from './change-hook';
import { createMemoryMonitor } from './memory-monitor';
import {
  SYNC_ITEMS_KEPT,
  TIMELINE_EXPORT_MAX,
  type AppStore,
  type SyncConfigRecord,
  type SyncEntityRecord,
  type SyncItemRecord,
  type AiAccessRecord,
  type AiProviderRecord,
  type AiStateRecord,
  type McpAccessRecord,
  type McpStateRecord,
  captureSummary,
  findingSummary,
  scratchpadKey,
  type CodeRunRow,
  type ProjectRecord,
  type ReviewResultRow,
  type ReviewSessionRow,
  type ReviewCaptureRow,
  type ReviewFindingRow,
  type ReviewEvidenceRow,
  type ReviewNoteRow,
  type ReviewSubmissionRow,
  type SavedPathGrant,
  type SavedPathKind,
  type NativeServiceRow,
  type SnapshotRow,
  type SiteCaRow,
  type SiteProcessRow,
  type SiteRecord,
  type SiteShareRow,
  type SystemChangeRow,
  type TunnelProvider,
  type LocalS3KeysRow,
  type SqlFileGrant,
  type StoredAccount,
  type StoredDeployRun,
  type ServerStoreSecretKey,
  type StoredSecret,
  type StoredProvisionRun,
  type StoredServerJob,
  type TrackedProcess,
  type PluginInstallRecord,
  type PluginRegistryCacheRow,
  provisionRunSummary,
  serverJobSummary,
  UNFINISHED_PROVISION_RUN_STATES,
  UNFINISHED_SERVER_JOB_STATES,
} from './types';

export interface MemoryStoreOptions {
  /** ISO timestamp source; tests pin it. */
  now?: () => string;
  /** Id source for history entries and known hosts; UUIDv7 by default. */
  newId?: () => string;
}

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

const sameScratchpad = (a: CodeScratchpadRef, b: CodeScratchpadRef): boolean =>
  scratchpadKey(a) === scratchpadKey(b);

const sameRepository = (a: RepoRef, b: RepoRef): boolean =>
  a.host === b.host && a.owner === b.owner && a.name === b.name;

const matchesTimeline = (event: TimelineEvent, filter: TimelineFilter): boolean =>
  (filter.environmentKey === undefined || event.environmentKey === filter.environmentKey) &&
  (filter.applet === undefined || event.applet === filter.applet) &&
  (filter.actor === undefined || event.actor.kind === filter.actor) &&
  (filter.kind === undefined || event.kind === filter.kind);

/**
 * A complete in-memory AppStore (spec 02 §6.1), used by tests and by the core until WP 1.7's SQLite store lands.
 * Everything going in and out is copied, so callers can't change stored state by mutating what they hold.
 * Deleting a connection also deletes its secrets, as the SQLite store's foreign keys will.
 */
/** The map key for a saved-path grant: its primary key. */
const savedKey = (kind: string, file: string): string => `${kind}\0${file}`;

export function createMemoryStore(options: MemoryStoreOptions = {}): AppStore {
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? (() => uuidv7());
  const copy = <T>(value: T): T => structuredClone(value);
  /** Rows of a connection's access (MCP's, AI's), copied, ordered by connection id as the SQLite store's are. */
  const byConnection = <T extends { connectionId: string }>(rows: Map<string, T>): T[] =>
    [...rows.values()]
      .sort((a, b) => (a.connectionId < b.connectionId ? -1 : a.connectionId > b.connectionId ? 1 : 0))
      .map(copy);

  const connections = new Map<string, Omit<ConnectionConfig, 'storedSecrets'>>();
  const groups = new Map<string, ConnectionGroup>();
  const secrets = new Map<string, { ciphertext: string; backend: string }>();
  const knownHosts = new Map<string, KnownHost>();
  let history: HistoryEntry[] = [];
  const queries = new Map<string, SavedQuery>();
  const folders = new Map<string, SavedQueryFolder>();
  const workspaces = new Map<string, WorkspaceState>();
  const drafts = new Map<string, Draft>();
  let settings: Settings = defaultSettings();
  const uiState = new Map<string, unknown>();
  const projects = new Map<string, ProjectRecord>();
  let links: (ProjectLinkRef & { createdAt: string })[] = [];
  const servers = new Map<string, Server>();
  const serverSecrets = new Map<string, StoredSecret>();
  const accounts = new Map<string, StoredAccount>();
  const accountSecrets = new Map<string, StoredSecret>();
  const dropAccount = (id: string) => {
    accounts.delete(id);
    for (const key of [...accountSecrets.keys()])
      if (key.startsWith(`${id}\u0000`)) accountSecrets.delete(key);
  };
  const scratchpads = new Map<string, CodeScratchpad>();
  const sites = new Map<string, SiteRecord>();
  const siteProcesses = new Map<string, SiteProcessRow>();
  const siteProcessKey = (siteId: string, processKey: string): string => `${siteId}\0${processKey}`;
  let siteCa: SiteCaRow | null = null;
  const systemChanges = new Map<string, SystemChangeRow>();
  const nativeServices = new Map<string, NativeServiceRow>();
  const snapshots = new Map<string, SnapshotRow>();
  const siteShares = new Map<string, SiteShareRow>();
  const tunnelSecrets = new Map<TunnelProvider, StoredSecret>();
  let localS3Keys: LocalS3KeysRow | null = null;
  /** Rows in the order of their key, as SQLite's ORDER BY gives them. */
  const byKey = <T>(rows: Map<string, T>): T[] =>
    [...rows.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => copy(row));
  // Oldest first; seq grows like SQLite's INTEGER PRIMARY KEY.
  let timeline: { seq: number; event: TimelineEvent }[] = [];
  let timelineSeq = 0;
  // Oldest first; seq is one more than the newest stored run's, as SQLite's INTEGER PRIMARY KEY gives it.
  let codeRuns: Array<CodeRunRow & { seq: number }> = [];
  const copyRun = (run: CodeRunRow): CodeRunRow => ({
    runId: run.runId,
    scratchpad: copy(run.scratchpad),
    summary: copy(run.summary),
    code: run.code,
    snapshot: Buffer.from(run.snapshot),
  });
  /** Drops the runs `drop` picks; returns how many went. */
  const dropRuns = (drop: (run: CodeRunRow & { seq: number }) => boolean): number => {
    const before = codeRuns.length;
    codeRuns = codeRuns.filter((run) => !drop(run));
    return before - codeRuns.length;
  };
  // In the order first put, as SQLite's rowid gives it.
  let deployRuns: StoredDeployRun[] = [];
  let smokeRuns: SmokeRun[] = [];
  /** A smoke run goes with its deploy run, as the SQLite store's ON DELETE CASCADE does. */
  const dropOrphanSmokeRuns = (): void => {
    const deploys = new Set(deployRuns.map((row) => row.run.deployId));
    smokeRuns = smokeRuns.filter((run) => deploys.has(run.deployId));
  };
  /** Newest first by start time, then the later put first: the SQLite store's order. */
  const newestRuns = (keep: (row: StoredDeployRun) => boolean): StoredDeployRun[] =>
    deployRuns
      .map((row, seq) => ({ row, seq }))
      .filter(({ row }) => keep(row))
      .sort((a, b) => b.row.run.startedAt.localeCompare(a.row.run.startedAt) || b.seq - a.seq)
      .map(({ row }) => row);
  const finalRun = (row: StoredDeployRun): boolean => DEPLOY_FINAL_STATES.includes(row.run.state);
  const newestSmokeRuns = (projectId: string, environmentKey: string): SmokeRun[] =>
    smokeRuns
      .map((run, seq) => ({ run, seq }))
      .filter(({ run }) => run.projectId === projectId && run.environmentKey === environmentKey)
      .sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt) || b.seq - a.seq)
      .map(({ run }) => run);
  // Server change jobs, in the order first put, newest first as the SQLite store lists them.
  let serverJobs: StoredServerJob[] = [];
  const newestJobs = (serverId: string): StoredServerJob[] =>
    serverJobs
      .map((row, seq) => ({ row, seq }))
      .filter(({ row }) => row.job.serverId === serverId)
      .sort((a, b) => b.row.job.startedAt.localeCompare(a.row.job.startedAt) || b.seq - a.seq)
      .map(({ row }) => row);
  const unfinishedJob = (row: StoredServerJob): boolean =>
    UNFINISHED_SERVER_JOB_STATES.includes(row.job.state);
  // Provisioning runs, as server jobs are kept.
  let provisionRuns: StoredProvisionRun[] = [];
  const newestProvisions = (serverId: string): StoredProvisionRun[] =>
    provisionRuns
      .map((row, seq) => ({ row, seq }))
      .filter(({ row }) => row.run.serverId === serverId)
      .sort((a, b) => b.row.run.startedAt.localeCompare(a.row.run.startedAt) || b.seq - a.seq)
      .map(({ row }) => row);
  const unfinishedProvision = (row: StoredProvisionRun): boolean =>
    UNFINISHED_PROVISION_RUN_STATES.includes(row.run.state);
  // Each Server's last audit, by Server id.
  const serverAudits = new Map<string, ServerAudit>();
  const reviewSessions = new Map<string, ReviewSessionRow>();
  // Per session, by step id.
  const reviewResults = new Map<string, Map<string, ReviewResultRow>>();
  // Oldest first.
  let reviewSubmissions: ReviewSubmissionRow[] = [];
  // Review Phase 2 plan §3.4: by id; they go with their session and move when it is superseded.
  const reviewEvidence = new Map<string, ReviewEvidenceRow>();
  // Review Phase 3 plan §3.2.1: by id; as the evidence, they go with their session and move when it is superseded.
  const reviewNotes = new Map<string, ReviewNoteRow>();
  // Review Phase 3 plan §3.1.7: captures, and hosts remembered per repository (`host owner name` lowercase).
  const reviewCaptures = new Map<string, ReviewCaptureRow>();
  // WP 14.14a: findings, by id; as captures, they go with their session and move when it is superseded.
  const reviewFindings = new Map<string, ReviewFindingRow>();
  const browseHosts = new Map<string, { host: string; port: number; at: string }[]>();
  const repoKey = (r: RepoRef) => `${r.host} ${r.owner} ${r.name}`.toLowerCase();
  /** As the SQLite store reports it: no environment once the Project is gone. */
  const readSession = (row: ReviewSessionRow): ReviewSessionRow => ({
    ...copy(row),
    environmentKey: row.projectId === null ? null : row.environmentKey,
  });
  const requireSession = (id: string): ReviewSessionRow => {
    const found = reviewSessions.get(id);
    if (!found) throw suiteError('NOT_FOUND', `No review session with id ${id}`);
    return found;
  };
  const removeSession = (id: string): void => {
    reviewSessions.delete(id);
    reviewResults.delete(id);
    reviewSubmissions = reviewSubmissions.filter((row) => row.submission.sessionId !== id);
    for (const [evidenceId, row] of reviewEvidence)
      if (row.sessionId === id) reviewEvidence.delete(evidenceId);
    for (const [noteId, row] of reviewNotes) if (row.sessionId === id) reviewNotes.delete(noteId);
    for (const [captureId, row] of reviewCaptures) if (row.sessionId === id) reviewCaptures.delete(captureId);
    for (const [findingId, row] of reviewFindings) if (row.sessionId === id) reviewFindings.delete(findingId);
  };
  /** Whether a session's pull request closed before `before` (ISO): retention takes its records. */
  const closedBefore = (sessionId: string, before: string): boolean => {
    const closedAt = reviewSessions.get(sessionId)?.closedAt ?? null;
    return closedAt !== null && closedAt < before;
  };
  /** Oldest first, as the SQLite store orders them. */
  const oldestFirst = <T extends { id: string; createdAt: string }>(rows: Iterable<T>): T[] =>
    [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  /** A session's records of one kind, oldest first. */
  const ofSession = <T extends { id: string; sessionId: string; createdAt: string }>(
    rows: Map<string, T>,
    sessionId: string,
  ): T[] => oldestFirst([...rows.values()].filter((row) => row.sessionId === sessionId));
  /** Retention: removes the records of sessions whose pull request closed before `before`; how many. */
  const removeClosed = <T extends { id: string; sessionId: string }>(
    rows: Map<string, T>,
    before: string,
  ): number => {
    let removed = 0;
    for (const row of [...rows.values()])
      if (closedBefore(row.sessionId, before) && rows.delete(row.id)) removed++;
    return removed;
  };
  // Newest first.
  let notifications: SuiteNotification[] = [];
  const ledger = memoryLedgerSink();
  const approvals = new Set<string>();
  // By `owner\0pid`.
  const tracked = new Map<string, TrackedProcess>();
  // WP 5.2 plan §3.11: install records by `driverId\0version`, and the one cached registry list.
  const pluginInstalls = new Map<string, PluginInstallRecord>();
  let registryCache: PluginRegistryCacheRow | null = null;
  const mcpState: McpStateRecord = {
    enabled: false,
    sources: { findings: false, requests: false, deploys: false },
  };
  const mcpAccess = new Map<string, McpAccessRecord>();
  const aiState: AiStateRecord = { enabled: false, defaultProviderId: null };
  // In the order they were added; a replaced one keeps its place, as the SQLite store's rowid does.
  const aiProviders = new Map<string, AiProviderRecord>();
  const aiSecrets = new Map<string, StoredSecret>();
  const aiAccess = new Map<string, AiAccessRecord>();
  const grants = new Map<string, SqlFileGrant>();
  const savedGrants = new Map<string, SavedPathGrant>();
  let seedMarker = true;
  // The seed's list, by savedKey, in the order it was stored.
  const seedList = new Map<string, { kind: SavedPathKind; path: string }>();
  let closed = false;

  const open = (): void => {
    if (closed) throw suiteError('INTERNAL', 'The app store is closed');
  };
  const monitor = createMemoryMonitor({ open, newId, hasServer: (id) => servers.has(id) });
  const secretId = (connectionId: string, key: SecretKey): string => `${connectionId}\u0000${key}`;
  const secretKeys = (connectionId: string): SecretKey[] =>
    [...secrets.keys()]
      .filter((id) => id.startsWith(`${connectionId}\u0000`))
      .map((id) => id.slice(connectionId.length + 1) as SecretKey)
      .sort();
  const sameLink = (a: ProjectLinkRef, b: ProjectLinkRef): boolean =>
    a.projectId === b.projectId &&
    a.environmentKey === b.environmentKey &&
    a.applet === b.applet &&
    a.kind === b.kind &&
    a.targetId === b.targetId;
  const toRef = ({ projectId, environmentKey, applet, kind, targetId }: ProjectLinkRef): ProjectLinkRef => ({
    projectId,
    environmentKey,
    applet,
    kind,
    targetId,
  });
  const dropServerSecrets = (serverId: string): void => {
    for (const key of [...serverSecrets.keys()])
      if (key.startsWith(`${serverId}\u0000`)) serverSecrets.delete(key);
  };
  const ownerOf = (rootPath: string): ProjectRecord | undefined =>
    [...projects.values()].find((project) => project.rootPath === rootPath);
  const withSecrets = (config: Omit<ConnectionConfig, 'storedSecrets'>): ConnectionConfig => ({
    ...copy(config),
    storedSecrets: secretKeys(config.id),
  });
  // WP 5.20 plan §3.8: sync's configuration, entity bases (by `<kind>/<id>`) and review list.
  let syncConfig: SyncConfigRecord | null = null;
  const syncEntities = new Map<string, SyncEntityRecord>();
  let syncItems: SyncItemRecord[] = [];
  const byAt = (a: SyncItemRecord, b: SyncItemRecord): number =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

  return withChangeHook({
    connections: {
      list() {
        open();
        return [...connections.values()].sort(byOrder).map(withSecrets);
      },
      get(id) {
        open();
        const config = connections.get(id);
        return config ? withSecrets(config) : null;
      },
      save(config) {
        open();
        // A caller may pass a full ConnectionConfig; storedSecrets is derived, never stored.
        const stored: Omit<ConnectionConfig, 'storedSecrets'> & { storedSecrets?: unknown } = copy(config);
        delete stored.storedSecrets;
        connections.set(config.id, stored);
        return withSecrets(stored);
      },
      delete(id) {
        open();
        connections.delete(id);
        for (const key of secretKeys(id)) secrets.delete(secretId(id, key));
        mcpAccess.delete(id);
        aiAccess.delete(id);
      },
      touch(id) {
        open();
        const config = connections.get(id);
        if (config) config.lastUsedAt = now();
      },
      move(items) {
        open();
        for (const { id, groupId, order } of items) {
          const config = connections.get(id);
          if (config) Object.assign(config, { groupId, order });
        }
      },
    },
    groups: {
      list() {
        open();
        return [...groups.values()].sort(byOrder).map(copy);
      },
      save(group) {
        open();
        groups.set(group.id, copy(group));
        return copy(group);
      },
      delete(id, moveChildrenTo) {
        open();
        groups.delete(id);
        for (const group of groups.values()) if (group.parentId === id) group.parentId = moveChildrenTo;
        for (const config of connections.values()) if (config.groupId === id) config.groupId = moveChildrenTo;
      },
      reorder(items) {
        open();
        for (const { id, parentId, order } of items) {
          const group = groups.get(id);
          if (group) Object.assign(group, { parentId, order });
        }
      },
    },
    secrets: {
      get(connectionId, key) {
        open();
        const value = secrets.get(secretId(connectionId, key));
        return value ? copy(value) : null;
      },
      set(connectionId, key, value) {
        open();
        if (value === null) secrets.delete(secretId(connectionId, key));
        else secrets.set(secretId(connectionId, key), copy(value));
      },
      keys(connectionId) {
        open();
        return secretKeys(connectionId);
      },
      deleteAll(connectionId) {
        open();
        for (const key of secretKeys(connectionId)) secrets.delete(secretId(connectionId, key));
      },
      copy(fromConnectionId, toConnectionId) {
        open();
        for (const key of secretKeys(fromConnectionId)) {
          const value = secrets.get(secretId(fromConnectionId, key));
          if (value) secrets.set(secretId(toConnectionId, key), copy(value));
        }
      },
    },
    knownHosts: {
      list() {
        open();
        return [...knownHosts.values()].map(copy);
      },
      find(host, port) {
        open();
        return [...knownHosts.values()].filter((k) => k.host === host && k.port === port).map(copy);
      },
      add(entry) {
        open();
        const added: KnownHost = { ...copy(entry), id: newId(), addedAt: now(), source: 'suite' };
        knownHosts.set(added.id, added);
        return copy(added);
      },
      remove(id) {
        open();
        knownHosts.delete(id);
      },
    },
    history: {
      add(entry) {
        open();
        history.push({ ...copy(entry), id: newId() });
      },
      search(query) {
        open();
        const text = query.text?.toLowerCase();
        return history
          .filter(
            (e) =>
              (query.connectionId === undefined || e.connectionId === query.connectionId) &&
              (query.status === undefined || e.status === query.status) &&
              (query.before === undefined || e.executedAt < query.before) &&
              (text === undefined || e.sql.toLowerCase().includes(text)),
          )
          .sort((a, b) => b.executedAt.localeCompare(a.executedAt) || b.id.localeCompare(a.id))
          .slice(0, query.limit)
          .map(copy);
      },
      delete(ids) {
        open();
        const doomed = new Set(ids);
        history = history.filter((e) => !doomed.has(e.id));
      },
      clear(connectionId) {
        open();
        history = connectionId === undefined ? [] : history.filter((e) => e.connectionId !== connectionId);
      },
      prune({ maxEntries, retentionDays }) {
        open();
        const before = history.length;
        if (retentionDays > 0) {
          const cutoff = new Date(Date.parse(now()) - retentionDays * 86_400_000).toISOString();
          history = history.filter((e) => e.executedAt >= cutoff);
        }
        if (maxEntries > 0 && history.length > maxEntries) {
          history = history
            .sort((a, b) => b.executedAt.localeCompare(a.executedAt) || b.id.localeCompare(a.id))
            .slice(0, maxEntries);
        }
        return before - history.length;
      },
    },
    savedQueries: {
      list() {
        open();
        return {
          queries: [...queries.values()].sort(byOrder).map(copy),
          folders: [...folders.values()].sort(byOrder).map(copy),
        };
      },
      save(query) {
        open();
        queries.set(query.id, copy(query));
        return copy(query);
      },
      delete(id) {
        open();
        queries.delete(id);
      },
      saveFolder(folder) {
        open();
        folders.set(folder.id, copy(folder));
        return copy(folder);
      },
      deleteFolder(id) {
        open();
        const folder = folders.get(id);
        if (!folder) return;
        folders.delete(id);
        for (const query of queries.values()) if (query.folderId === id) query.folderId = folder.parentId;
        for (const child of folders.values()) if (child.parentId === id) child.parentId = folder.parentId;
      },
      move(items) {
        open();
        for (const { id, folderId, order } of items) {
          const query = queries.get(id);
          if (query) Object.assign(query, { folderId, order });
        }
      },
    },
    workspace: {
      load(windowId) {
        open();
        const state = workspaces.get(windowId);
        return state ? copy(state) : null;
      },
      save(state) {
        open();
        workspaces.set(state.windowId, copy(state));
      },
      listWindows() {
        open();
        return [...workspaces.keys()].sort();
      },
      deleteWindow(windowId) {
        open();
        workspaces.delete(windowId);
      },
    },
    drafts: {
      get(tabId) {
        open();
        const draft = drafts.get(tabId);
        return draft ? copy(draft) : null;
      },
      save(draft) {
        open();
        drafts.set(draft.tabId, copy(draft));
      },
      delete(tabId) {
        open();
        drafts.delete(tabId);
      },
    },
    settings: {
      get() {
        open();
        return copy(settings);
      },
      set(key, value) {
        open();
        settings = { ...settings, [key]: parseSettingValue(key, value) };
        return copy(settings);
      },
      reset(keys) {
        open();
        const defaults = defaultSettings();
        if (keys === undefined) settings = defaults;
        else for (const key of keys) settings = { ...settings, [key]: defaults[key] };
        return copy(settings);
      },
    },
    uiState: {
      get(key) {
        open();
        return uiState.has(key) ? copy(uiState.get(key)) : null;
      },
      set(key, value) {
        open();
        uiState.set(key, copy(value));
      },
    },
    projects: {
      list() {
        open();
        return [...projects.values()].sort((a, b) => a.data.name.localeCompare(b.data.name)).map(copy);
      },
      get(id) {
        open();
        const record = projects.get(id);
        return record ? copy(record) : null;
      },
      byRoot(rootPath) {
        open();
        const record = ownerOf(rootPath);
        return record ? copy(record) : null;
      },
      insert(record) {
        open();
        if (ownerOf(record.rootPath)) throw folderTaken(record.rootPath);
        const stored: ProjectRecord = {
          id: newId(),
          rootPath: record.rootPath,
          createdAt: now(),
          data: copy(record.data),
        };
        projects.set(stored.id, stored);
        return copy(stored);
      },
      update(id, patch) {
        open();
        const record = projects.get(id);
        if (!record) throw notFound('Project', id);
        const { rootPath = record.rootPath, ...data } = copy(patch);
        const owner = ownerOf(rootPath);
        if (owner && owner.id !== id) throw folderTaken(rootPath);
        const updated: ProjectRecord = { ...record, rootPath, data: { ...record.data, ...data } };
        projects.set(id, updated);
        return copy(updated);
      },
      remove(id) {
        open();
        projects.delete(id);
        links = links.filter((link) => link.projectId !== id);
        timeline = timeline.filter((row) => row.event.projectId !== id);
        deployRuns = deployRuns.filter((row) => row.run.projectId !== id);
        dropOrphanSmokeRuns();
        dropRuns(({ scratchpad }) => scratchpad.source === 'shared' && scratchpad.projectId === id);
        // As the SQLite store's ON DELETE SET NULL does; environmentKey goes with it.
        for (const pad of scratchpads.values())
          if (pad.projectId === id)
            scratchpads.set(pad.id, { ...pad, projectId: null, environmentKey: null });
        for (const site of sites.values())
          if (site.projectId === id) sites.set(site.id, { ...site, projectId: null, environmentKey: null });
        for (const session of reviewSessions.values()) if (session.projectId === id) session.projectId = null;
      },
    },
    projectLinks: {
      forProject(projectId, environmentKey) {
        open();
        return links
          .filter(
            (link) =>
              link.projectId === projectId &&
              (environmentKey === undefined || link.environmentKey === environmentKey),
          )
          .map(toRef);
      },
      forTarget(applet, kind, targetId) {
        open();
        return links
          .filter((link) => link.applet === applet && link.kind === kind && link.targetId === targetId)
          .map(toRef);
      },
      targets(applet, kind) {
        open();
        return [
          ...new Set(
            links.filter((link) => link.applet === applet && link.kind === kind).map((link) => link.targetId),
          ),
        ];
      },
      add(ref) {
        open();
        // A link needs its Project, as the SQLite store's foreign key does.
        if (!projects.has(ref.projectId)) throw suiteError('INTERNAL', `No Project with id ${ref.projectId}`);
        if (!links.some((link) => sameLink(link, ref))) links.push({ ...toRef(ref), createdAt: now() });
      },
      remove(ref) {
        open();
        links = links.filter((link) => !sameLink(link, ref));
      },
      removeTarget(applet, kind, targetId) {
        open();
        const doomed = links.filter(
          (link) => link.applet === applet && link.kind === kind && link.targetId === targetId,
        );
        links = links.filter((link) => !doomed.includes(link));
        return [...new Set(doomed.map((link) => link.projectId))];
      },
      removeEnvironment(projectId, environmentKey) {
        open();
        links = links.filter(
          (link) => link.projectId !== projectId || link.environmentKey !== environmentKey,
        );
      },
    },
    servers: {
      list() {
        open();
        return [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)).map(copy);
      },
      get(id) {
        open();
        const server = servers.get(id);
        return server ? copy(server) : null;
      },
      insert(draft: ServerDraft) {
        open();
        const server: Server = { ...copy(draft), id: newId() };
        servers.set(server.id, server);
        return copy(server);
      },
      update(id, draft) {
        open();
        if (!servers.has(id)) throw notFound('Server', id);
        const server: Server = { ...copy(draft), id };
        servers.set(id, server);
        return copy(server);
      },
      remove(id) {
        open();
        servers.delete(id);
        dropServerSecrets(id);
        // As the SQLite store's ON DELETE SET NULL does.
        deployRuns = deployRuns.map((row) =>
          row.run.serverId === id ? { ...row, run: { ...row.run, serverId: null } } : row,
        );
        // As its ON DELETE CASCADE does.
        serverJobs = serverJobs.filter((row) => row.job.serverId !== id);
        provisionRuns = provisionRuns.filter((row) => row.run.serverId !== id);
        serverAudits.delete(id);
        monitor.removeServer(id);
      },
    },
    accounts: {
      list() {
        open();
        return [...accounts.values()].map(copy);
      },
      get(id) {
        open();
        const account = accounts.get(id);
        return account ? copy(account) : null;
      },
      put(account) {
        open();
        for (const other of [...accounts.values()])
          if (other.id !== account.id && other.kind === account.kind && other.host === account.host)
            dropAccount(other.id);
        accounts.set(account.id, copy(account));
      },
      update(id, patch) {
        open();
        const account = accounts.get(id);
        if (!account) throw suiteError('NOT_FOUND', `Account ${id} not found`);
        const next = { ...account, ...definedOnly(patch) };
        accounts.set(id, next);
        return copy(next);
      },
      remove(id) {
        open();
        dropAccount(id);
      },
    },
    accountSecrets: {
      get(accountId, key) {
        open();
        const value = accountSecrets.get(`${accountId}\u0000${key}`);
        return value ? copy(value) : null;
      },
      set(accountId, key, value) {
        open();
        // A secret needs its account, as the SQLite store's foreign key does.
        if (value !== null && !accounts.has(accountId))
          throw suiteError('INTERNAL', `No account with id ${accountId}`);
        if (value === null) accountSecrets.delete(`${accountId}\u0000${key}`);
        else accountSecrets.set(`${accountId}\u0000${key}`, copy(value));
      },
    },
    deployRuns: {
      put(row) {
        open();
        // A run needs its Project, as the SQLite store's foreign key does.
        if (!projects.has(row.run.projectId))
          throw suiteError('INTERNAL', `No Project with id ${row.run.projectId}`);
        const at = deployRuns.findIndex((stored) => stored.run.deployId === row.run.deployId);
        if (at === -1) deployRuns.push(copy(row));
        else deployRuns[at] = copy(row);
      },
      get(deployId) {
        open();
        const row = deployRuns.find((stored) => stored.run.deployId === deployId);
        return row ? copy(row) : null;
      },
      list(projectId, { environmentKey, after, limit }) {
        open();
        const rows = newestRuns(
          ({ run }) =>
            run.projectId === projectId &&
            (environmentKey === undefined || run.environmentKey === environmentKey),
        );
        let start = 0;
        if (after !== undefined) {
          const at = rows.findIndex((row) => row.run.deployId === after);
          if (at === -1) return null;
          start = at + 1;
        }
        return { runs: rows.slice(start, start + limit).map(copy), more: rows.length > start + limit };
      },
      unfinished() {
        open();
        return newestRuns((row) => !finalRun(row))
          .reverse()
          .map(copy);
      },
      lastSucceeded(projectId, environmentKey) {
        open();
        const [row] = newestRuns(
          ({ run }) =>
            run.projectId === projectId &&
            run.environmentKey === environmentKey &&
            run.kind === 'deploy' &&
            run.state === 'succeeded',
        );
        return row ? copy(row) : null;
      },
      prune(projectId, keep) {
        open();
        const kept = new Set(newestRuns(({ run }) => run.projectId === projectId).slice(0, keep));
        const before = deployRuns.length;
        deployRuns = deployRuns.filter(
          (row) => row.run.projectId !== projectId || kept.has(row) || !finalRun(row),
        );
        dropOrphanSmokeRuns();
        return before - deployRuns.length;
      },
      recent(limit) {
        open();
        return newestRuns(() => true)
          .slice(0, limit)
          .map(copy);
      },
    },
    deploySmokeRuns: {
      put(run) {
        open();
        if (!deployRuns.some((row) => row.run.deployId === run.deployId))
          throw suiteError('INTERNAL', `No deploy run with id ${run.deployId}`);
        const at = smokeRuns.findIndex((kept) => kept.smokeRunId === run.smokeRunId);
        if (at === -1) smokeRuns.push(copy(run));
        else smokeRuns[at] = copy(run);
      },
      get(smokeRunId) {
        open();
        const run = smokeRuns.find((kept) => kept.smokeRunId === smokeRunId);
        return run ? copy(run) : null;
      },
      list(projectId, environmentKey, limit) {
        open();
        return (
          newestSmokeRuns(projectId, environmentKey)
            .slice(0, limit)
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- a summary leaves the results out
            .map(({ checks, ...summary }) => copy(summary))
        );
      },
      prune(projectId, environmentKey, keep) {
        open();
        const gone = new Set(newestSmokeRuns(projectId, environmentKey).slice(keep));
        smokeRuns = smokeRuns.filter((run) => !gone.has(run));
        return gone.size;
      },
    },
    serverJobs: {
      put(row) {
        open();
        // A job needs its Server, as the SQLite store's foreign key does.
        if (!servers.has(row.job.serverId))
          throw suiteError('INTERNAL', `No Server with id ${row.job.serverId}`);
        const at = serverJobs.findIndex((stored) => stored.job.jobId === row.job.jobId);
        if (at === -1) serverJobs.push(copy(row));
        else serverJobs[at] = copy(row);
      },
      get(jobId) {
        open();
        const row = serverJobs.find((stored) => stored.job.jobId === jobId);
        return row ? copy(row) : null;
      },
      list(serverId, { after, limit }) {
        open();
        const rows = newestJobs(serverId);
        let start = 0;
        if (after !== undefined) {
          const at = rows.findIndex((row) => row.job.jobId === after);
          if (at === -1) return null;
          start = at + 1;
        }
        const jobs = rows.slice(start, start + limit).map(({ job }) => serverJobSummary(job));
        return { jobs, more: rows.length > start + limit };
      },
      unfinished() {
        open();
        return serverJobs
          .map((row, seq) => ({ row, seq }))
          .filter(({ row }) => unfinishedJob(row))
          .sort((a, b) => a.row.job.startedAt.localeCompare(b.row.job.startedAt) || a.seq - b.seq)
          .map(({ row }) => copy(row));
      },
      prune(serverId, keep) {
        open();
        const kept = new Set(newestJobs(serverId).slice(0, keep));
        const before = serverJobs.length;
        serverJobs = serverJobs.filter(
          (row) => row.job.serverId !== serverId || kept.has(row) || unfinishedJob(row),
        );
        return before - serverJobs.length;
      },
    },
    provisionRuns: {
      put(row) {
        open();
        // A run needs its Server, as the SQLite store's foreign key does.
        if (!servers.has(row.run.serverId))
          throw suiteError('INTERNAL', `No Server with id ${row.run.serverId}`);
        const at = provisionRuns.findIndex((stored) => stored.run.provisionId === row.run.provisionId);
        if (at === -1) provisionRuns.push(copy(row));
        else provisionRuns[at] = copy(row);
      },
      get(provisionId) {
        open();
        const row = provisionRuns.find((stored) => stored.run.provisionId === provisionId);
        return row ? copy(row) : null;
      },
      list(serverId, { after, limit }) {
        open();
        const rows = newestProvisions(serverId);
        let start = 0;
        if (after !== undefined) {
          const at = rows.findIndex((row) => row.run.provisionId === after);
          if (at === -1) return null;
          start = at + 1;
        }
        const runs = rows.slice(start, start + limit).map(({ run }) => provisionRunSummary(run));
        return { runs, more: rows.length > start + limit };
      },
      unfinished() {
        open();
        return provisionRuns
          .map((row, seq) => ({ row, seq }))
          .filter(({ row }) => unfinishedProvision(row))
          .sort((a, b) => a.row.run.startedAt.localeCompare(b.row.run.startedAt) || a.seq - b.seq)
          .map(({ row }) => copy(row));
      },
      prune(serverId, keep) {
        open();
        const kept = new Set(newestProvisions(serverId).slice(0, keep));
        const before = provisionRuns.length;
        provisionRuns = provisionRuns.filter(
          (row) => row.run.serverId !== serverId || kept.has(row) || unfinishedProvision(row),
        );
        return before - provisionRuns.length;
      },
    },
    monitorServers: monitor.monitorServers,
    monitorAlerts: monitor.monitorAlerts,
    serverAudits: {
      get(serverId) {
        open();
        const audit = serverAudits.get(serverId);
        return audit ? copy(audit) : null;
      },
      put(audit) {
        open();
        // An audit needs its Server, as the SQLite store's foreign key does.
        if (!servers.has(audit.serverId)) throw suiteError('INTERNAL', `No Server with id ${audit.serverId}`);
        serverAudits.set(audit.serverId, copy(audit));
      },
    },
    serverSecrets: {
      get(serverId, key) {
        open();
        const value = serverSecrets.get(`${serverId}\u0000${key}`);
        return value ? copy(value) : null;
      },
      set(serverId, key, value) {
        open();
        // A secret needs its Server, as the SQLite store's foreign key does.
        if (value !== null && !servers.has(serverId))
          throw suiteError('INTERNAL', `No Server with id ${serverId}`);
        if (value === null) serverSecrets.delete(`${serverId}\u0000${key}`);
        else serverSecrets.set(`${serverId}\u0000${key}`, copy(value));
      },
      keys(serverId, prefix) {
        open();
        const from = `${serverId}\u0000`;
        return [...serverSecrets.keys()]
          .filter((key) => key.startsWith(`${from}${prefix}`))
          .map((key) => key.slice(from.length) as ServerStoreSecretKey)
          .sort();
      },
      removeAll(serverId) {
        open();
        dropServerSecrets(serverId);
      },
    },
    codeScratchpads: {
      list({ projectId }) {
        open();
        return [...scratchpads.values()]
          .filter((pad) => pad.projectId === null || (projectId !== undefined && pad.projectId === projectId))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
          .map(copy);
      },
      get(id) {
        open();
        const pad = scratchpads.get(id);
        return pad ? copy(pad) : null;
      },
      insert(draft) {
        open();
        // A scratchpad's Project must exist, as the SQLite store's foreign key requires.
        if (draft.projectId !== null && !projects.has(draft.projectId))
          throw suiteError('INTERNAL', `No Project with id ${draft.projectId}`);
        const at = now();
        const pad: CodeScratchpad = { id: newId(), ...copy(draft), createdAt: at, updatedAt: at };
        scratchpads.set(pad.id, pad);
        return copy(pad);
      },
      update(id, patch) {
        open();
        const current = scratchpads.get(id);
        if (!current) throw notFound('Scratchpad', id);
        const next: CodeScratchpad = { ...current, ...copy(definedOnly(patch)), updatedAt: now() };
        if (next.projectId !== null && !projects.has(next.projectId))
          throw suiteError('INTERNAL', `No Project with id ${next.projectId}`);
        scratchpads.set(id, next);
        return copy(next);
      },
      remove(id) {
        open();
        scratchpads.delete(id);
        dropRuns(({ scratchpad }) => scratchpad.source === 'personal' && scratchpad.scratchpadId === id);
      },
    },
    sites: {
      list() {
        open();
        return [...sites.values()]
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .map(copy);
      },
      get(id) {
        open();
        const site = sites.get(id);
        return site ? copy(site) : null;
      },
      insert(draft) {
        open();
        // A site's Project must exist, as the SQLite store's foreign key requires.
        if (draft.projectId !== null && !projects.has(draft.projectId))
          throw suiteError('INTERNAL', `No Project with id ${draft.projectId}`);
        const at = now();
        const site: SiteRecord = { id: newId(), ...copy(draft), createdAt: at, updatedAt: at };
        sites.set(site.id, site);
        return copy(site);
      },
      update(id, patch) {
        open();
        const current = sites.get(id);
        if (!current) throw notFound('Site', id);
        const next: SiteRecord = { ...current, ...copy(definedOnly(patch)), updatedAt: now() };
        sites.set(id, next);
        return copy(next);
      },
      remove(id) {
        open();
        sites.delete(id);
        for (const [key, row] of siteProcesses) if (row.siteId === id) siteProcesses.delete(key);
        for (const [key, row] of siteShares) if (row.siteId === id) siteShares.delete(key);
      },
    },
    siteProcesses: {
      list() {
        open();
        return [...siteProcesses.values()]
          .sort((a, b) => a.siteId.localeCompare(b.siteId) || a.processKey.localeCompare(b.processKey))
          .map(copy);
      },
      put(row) {
        open();
        // As the SQLite store's foreign key requires.
        if (!sites.has(row.siteId)) throw suiteError('INTERNAL', `No site with id ${row.siteId}`);
        siteProcesses.set(siteProcessKey(row.siteId, row.processKey), copy(row));
      },
      remove(siteId, processKey) {
        open();
        siteProcesses.delete(siteProcessKey(siteId, processKey));
      },
      requestStopAll() {
        open();
        for (const row of siteProcesses.values()) row.stopRequested = true;
      },
    },
    siteCa: {
      get() {
        open();
        return siteCa === null ? null : copy(siteCa);
      },
      set(row) {
        open();
        siteCa = copy(row);
      },
      remove() {
        open();
        siteCa = null;
      },
    },
    siteSystemChanges: {
      list() {
        open();
        return byKey(systemChanges);
      },
      get(kind) {
        open();
        const row = systemChanges.get(kind);
        return row ? copy(row) : null;
      },
      put(row) {
        open();
        systemChanges.set(row.kind, copy(row));
      },
      remove(kind) {
        open();
        systemChanges.delete(kind);
      },
    },
    snapshots: {
      list() {
        open();
        return byKey(snapshots);
      },
      get(id) {
        open();
        const found = snapshots.get(id);
        return found === undefined ? null : copy(found);
      },
      put(row) {
        open();
        snapshots.set(row.id, copy(row));
      },
      remove(id) {
        open();
        snapshots.delete(id);
      },
    },
    nativeServices: {
      list() {
        open();
        return byKey(nativeServices);
      },
      put(row) {
        open();
        nativeServices.set(row.id, copy(row));
      },
      remove(id) {
        open();
        nativeServices.delete(id);
      },
    },
    siteShares: {
      list() {
        open();
        return byKey(siteShares);
      },
      put(row) {
        open();
        // As the SQLite store's foreign key requires.
        if (!sites.has(row.siteId)) throw suiteError('INTERNAL', `No site with id ${row.siteId}`);
        siteShares.set(row.id, copy(row));
      },
      remove(id) {
        open();
        siteShares.delete(id);
      },
    },
    tunnelSecrets: {
      get(provider) {
        open();
        const value = tunnelSecrets.get(provider);
        return value ? copy(value) : null;
      },
      set(provider, value) {
        open();
        if (value === null) tunnelSecrets.delete(provider);
        else tunnelSecrets.set(provider, copy(value));
      },
    },
    localS3Keys: {
      get() {
        open();
        return localS3Keys === null ? null : copy(localS3Keys);
      },
      create(row) {
        open();
        localS3Keys ??= copy(row);
        return copy(localS3Keys);
      },
    },
    codeRuns: {
      insert(row) {
        open();
        // As the SQLite store's foreign keys and unique id require.
        const { scratchpad } = row;
        if (
          scratchpad.source === 'personal'
            ? !scratchpads.has(scratchpad.scratchpadId)
            : !projects.has(scratchpad.projectId)
        )
          throw suiteError('INTERNAL', 'No such scratchpad or Project');
        if (codeRuns.some((run) => run.runId === row.runId))
          throw suiteError('INTERNAL', `A code run ${row.runId} is already stored`);
        codeRuns.push({ ...copyRun(row), seq: (codeRuns.at(-1)?.seq ?? 0) + 1 });
      },
      list(ref, { beforeSeq, limit }) {
        open();
        const rows = codeRuns
          .filter(
            (run) => sameScratchpad(run.scratchpad, ref) && (beforeSeq === undefined || run.seq < beforeSeq),
          )
          .reverse()
          .slice(0, limit + 1);
        const kept = rows.slice(0, limit);
        return {
          runs: kept.map((run) => ({ seq: run.seq, summary: copy(run.summary) })),
          nextSeq: rows.length > limit ? (kept.at(-1)?.seq ?? null) : null,
        };
      },
      get(runId) {
        open();
        const run = codeRuns.find((stored) => stored.runId === runId);
        return run ? { ...copyRun(run), seq: run.seq } : null;
      },
      remove(runId) {
        open();
        dropRuns((run) => run.runId === runId);
      },
      clear(ref) {
        open();
        dropRuns((run) => sameScratchpad(run.scratchpad, ref));
      },
      pruneScratchpads(keep, ref) {
        open();
        const counts = new Map<string, number>();
        const drop = new Set<number>();
        for (const run of [...codeRuns].reverse()) {
          if (ref && !sameScratchpad(run.scratchpad, ref)) continue;
          const key = scratchpadKey(run.scratchpad);
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          if (count > keep) drop.add(run.seq);
        }
        return dropRuns((run) => drop.has(run.seq));
      },
      pruneTotal(maxBytes) {
        open();
        let total = 0;
        const drop = new Set<number>();
        for (const run of [...codeRuns].reverse()) {
          total += run.snapshot.byteLength;
          if (total > maxBytes) drop.add(run.seq);
        }
        return dropRuns((run) => drop.has(run.seq));
      },
    },
    timeline: {
      append(event) {
        open();
        // As the SQLite store's foreign key requires.
        if (!projects.has(event.projectId))
          throw suiteError('INTERNAL', `No Project with id ${event.projectId}`);
        timeline.push({ seq: ++timelineSeq, event: copy(event) });
      },
      page(projectId, filter, before, limit) {
        open();
        const rows = timeline
          .filter(
            (row) =>
              row.event.projectId === projectId &&
              (before === null || row.seq < before) &&
              matchesTimeline(row.event, filter),
          )
          .reverse()
          .slice(0, limit + 1);
        const kept = rows.slice(0, limit);
        return {
          events: kept.map((row) => copy(row.event)),
          lastSeq: rows.length > limit ? (kept.at(-1)?.seq ?? null) : null,
        };
      },
      all(projectId, filter) {
        open();
        return timeline
          .filter((row) => row.event.projectId === projectId && matchesTimeline(row.event, filter))
          .reverse()
          .slice(0, TIMELINE_EXPORT_MAX)
          .map((row) => copy(row.event));
      },
      prune(projectId, { days, maxEntries }, now) {
        open();
        const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
        const mine = timeline.filter((row) => row.event.projectId === projectId && row.event.at >= cutoff);
        const kept = new Set(mine.slice(-maxEntries).map((row) => row.seq));
        const before = timeline.length;
        timeline = timeline.filter((row) => row.event.projectId !== projectId || kept.has(row.seq));
        return before - timeline.length;
      },
      projectsWithEvents() {
        open();
        return [...new Set(timeline.map((row) => row.event.projectId))];
      },
    },
    notifications: {
      add(notification, keep) {
        open();
        notifications = [copy(notification), ...notifications].slice(0, keep);
      },
      list() {
        open();
        return notifications.map(copy);
      },
      markRead(ids) {
        open();
        const marked = ids === undefined ? null : new Set(ids);
        notifications = notifications.map((n) =>
          marked === null || marked.has(n.id) ? { ...n, read: true } : n,
        );
      },
    },
    egressLedger: {
      record(use) {
        open();
        ledger.use(copy(use));
      },
      list() {
        open();
        return ledger
          .rows()
          .sort(
            (a, b) =>
              a.applet.localeCompare(b.applet) ||
              a.host.localeCompare(b.host) ||
              a.port - b.port ||
              a.protocol.localeCompare(b.protocol) ||
              sourceKey(a.source).localeCompare(sourceKey(b.source)),
          );
      },
    },
    programApprovals: {
      has(hash) {
        open();
        return approvals.has(hash);
      },
      add(hash) {
        open();
        approvals.add(hash);
      },
    },
    trackedProcesses: {
      add(row) {
        open();
        tracked.set(`${row.owner}\0${row.pid}`, { ...row });
      },
      remove(owner, pid) {
        open();
        tracked.delete(`${owner}\0${pid}`);
      },
      list() {
        open();
        // SQLite's binary order: by owner, then pid.
        return [...tracked.values()]
          .sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : a.pid - b.pid))
          .map((row) => ({ ...row }));
      },
      clear() {
        open();
        tracked.clear();
      },
    },
    pluginInstalls: {
      list() {
        open();
        // SQLite's binary order: by driver id, then version.
        return [...pluginInstalls.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([, record]) => copy(record));
      },
      get(driverId, version) {
        open();
        const found = pluginInstalls.get(`${driverId}\0${version}`);
        return found ? copy(found) : null;
      },
      put(record) {
        open();
        pluginInstalls.set(`${record.driverId}\0${record.version}`, copy(record));
      },
      delete(driverId, version) {
        open();
        pluginInstalls.delete(`${driverId}\0${version}`);
      },
      deleteDriver(driverId) {
        open();
        for (const record of [...pluginInstalls.values()])
          if (record.driverId === driverId) pluginInstalls.delete(`${driverId}\0${record.version}`);
      },
    },
    pluginRegistryCache: {
      get() {
        open();
        return registryCache === null
          ? null
          : { ...registryCache, registryBytes: new Uint8Array(registryCache.registryBytes) };
      },
      put(row) {
        open();
        // As the SQLite table's CHECK refuses one outside it.
        if (!Number.isInteger(row.sequence) || row.sequence < 1 || row.sequence > 2 ** 31)
          throw suiteError('INTERNAL', 'A registry sequence is from 1 to 2^31');
        registryCache = { ...row, registryBytes: new Uint8Array(row.registryBytes) };
      },
      clear() {
        open();
        registryCache = null;
      },
    },
    mcp: {
      state() {
        open();
        return copy(mcpState);
      },
      setEnabled(enabled) {
        open();
        mcpState.enabled = enabled;
      },
      setSource(source, enabled) {
        open();
        mcpState.sources[source] = enabled;
      },
      access() {
        open();
        return byConnection(mcpAccess);
      },
      accessFor(connectionId) {
        open();
        const found = mcpAccess.get(connectionId);
        return found ? copy(found) : null;
      },
      setAccess({ connectionId, writes, confirmedProtected }) {
        open();
        if (!connections.has(connectionId))
          throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
        const record = { connectionId, writes, confirmedProtected, updatedAt: now() };
        mcpAccess.set(connectionId, record);
        return copy(record);
      },
      removeAccess(connectionId) {
        open();
        mcpAccess.delete(connectionId);
      },
    },
    ai: {
      state() {
        open();
        return copy(aiState);
      },
      setEnabled(enabled) {
        open();
        aiState.enabled = enabled;
      },
      setDefault(providerId) {
        open();
        if (providerId !== null && !aiProviders.has(providerId))
          throw suiteError('NOT_FOUND', `AI provider ${providerId} not found`);
        aiState.defaultProviderId = providerId;
      },
      providers() {
        open();
        return [...aiProviders.values()].map(copy);
      },
      provider(id) {
        open();
        const found = aiProviders.get(id);
        return found ? copy(found) : null;
      },
      saveProvider(provider) {
        open();
        const at = now();
        const record = {
          ...provider,
          createdAt: aiProviders.get(provider.id)?.createdAt ?? at,
          updatedAt: at,
        };
        aiProviders.set(provider.id, record);
        return copy(record);
      },
      removeProvider(id) {
        open();
        aiProviders.delete(id);
        aiSecrets.delete(id);
        if (aiState.defaultProviderId === id) aiState.defaultProviderId = null;
      },
      secret(providerId) {
        open();
        const value = aiSecrets.get(providerId);
        return value ? copy(value) : null;
      },
      setSecret(providerId, value) {
        open();
        if (value === null) aiSecrets.delete(providerId);
        else if (!aiProviders.has(providerId))
          throw suiteError('NOT_FOUND', `AI provider ${providerId} not found`);
        else aiSecrets.set(providerId, copy(value));
      },
      access() {
        open();
        return byConnection(aiAccess);
      },
      accessFor(connectionId) {
        open();
        const found = aiAccess.get(connectionId);
        return found ? copy(found) : null;
      },
      setAccess({ connectionId, confirmedProtected }) {
        open();
        if (!connections.has(connectionId))
          throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
        const record = { connectionId, confirmedProtected, updatedAt: now() };
        aiAccess.set(connectionId, record);
        return copy(record);
      },
      removeAccess(connectionId) {
        open();
        aiAccess.delete(connectionId);
      },
    },
    savedPathGrants: {
      named(kind, name) {
        open();
        return [...savedGrants.values()]
          .filter((grant) => grant.kind === kind && path.basename(grant.path) === name)
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
          .map((grant) => ({ ...grant }));
      },
      all() {
        open();
        return [...savedGrants.values()]
          .sort((a, b) =>
            a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
          )
          .map((grant) => ({ ...grant }));
      },
      put(grant) {
        open();
        savedGrants.set(savedKey(grant.kind, grant.path), { ...grant });
      },
      remove(kind, file) {
        open();
        savedGrants.delete(savedKey(kind, file));
      },
      snapshotSeed(entries) {
        open();
        if (!seedMarker) return false;
        // Copied before anything changes, so a failing entry leaves the marker, as SQLite's rollback does.
        const rows = entries.map(({ kind, path: file }) => ({ kind, path: file }));
        for (const row of rows) seedList.set(savedKey(row.kind, row.path), row);
        seedMarker = false;
        return true;
      },
      pendingSeed() {
        open();
        return [...seedList.values()].map((row) => ({ ...row }));
      },
      removePendingSeed(kind, file) {
        open();
        seedList.delete(savedKey(kind, file));
      },
    },
    sqlFileGrants: {
      named(name) {
        open();
        return [...grants.values()]
          .filter((grant) => path.basename(grant.path) === name)
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
          .map((grant) => ({ ...grant }));
      },
      put(grant) {
        open();
        grants.set(grant.path, { ...grant });
      },
      prune(before) {
        open();
        const old = [...grants.values()].filter((grant) => grant.openedAt < before);
        for (const grant of old) grants.delete(grant.path);
        return old.length;
      },
      retain(keep) {
        open();
        const kept = new Set(keep);
        for (const key of [...grants.keys()]) if (!kept.has(key)) grants.delete(key);
      },
    },
    reviewSessions: {
      insert(row, supersedes, results = []) {
        open();
        // As the SQLite store's foreign key, primary key and unique index require.
        if (row.projectId !== null && !projects.has(row.projectId))
          throw suiteError('INTERNAL', 'No such Project');
        if (reviewSessions.has(row.id))
          throw suiteError('INTERNAL', `A review session ${row.id} is already stored`);
        const current = [...reviewSessions.values()].find(
          (session) =>
            session.id !== supersedes &&
            session.state !== 'superseded' &&
            session.number === row.number &&
            sameRepository(session.repository, row.repository),
        );
        if (current && row.state !== 'superseded')
          throw suiteError('INTERNAL', 'The pull request already has a current review session');
        const old = supersedes === undefined ? undefined : reviewSessions.get(supersedes);
        if (old) Object.assign(old, { state: 'superseded', updatedAt: row.createdAt });
        reviewSessions.set(row.id, copy(row));
        if (results.length > 0)
          reviewResults.set(row.id, new Map(results.map((result) => [result.stepId, { ...result }])));
        if (old)
          for (const moved of [
            ...reviewEvidence.values(),
            ...reviewNotes.values(),
            ...reviewCaptures.values(),
            ...reviewFindings.values(),
          ])
            if (moved.sessionId === old.id) moved.sessionId = row.id;
      },
      get(id) {
        open();
        const found = reviewSessions.get(id);
        return found ? readSession(found) : null;
      },
      current(repository, number) {
        open();
        const found = [...reviewSessions.values()].find(
          (session) =>
            session.state !== 'superseded' &&
            session.number === number &&
            sameRepository(session.repository, repository),
        );
        return found ? readSession(found) : null;
      },
      list({ repository, state }, limit) {
        open();
        return [...reviewSessions.values()]
          .filter(
            (session) =>
              (repository === undefined || sameRepository(session.repository, repository)) &&
              (state === undefined || session.state === state),
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
          .slice(0, limit)
          .map(readSession);
      },
      update(id, patch) {
        open();
        Object.assign(requireSession(id), copy(definedOnly(patch)));
      },
      remove(id) {
        open();
        removeSession(id);
      },
      pruneClosed(before) {
        open();
        const old = [...reviewSessions.values()].filter(
          (session) => session.closedAt !== null && session.closedAt < before,
        );
        for (const session of old) removeSession(session.id);
        return old.length;
      },
    },
    reviewResults: {
      list(sessionId) {
        open();
        return [...(reviewResults.get(sessionId)?.values() ?? [])]
          .sort((a, b) => (a.stepId < b.stepId ? -1 : a.stepId > b.stepId ? 1 : 0))
          .map((row) => ({ ...row }));
      },
      set(sessionId, stepId, result, note, at) {
        open();
        requireSession(sessionId);
        let results = reviewResults.get(sessionId);
        if (!results) reviewResults.set(sessionId, (results = new Map<string, ReviewResultRow>()));
        const previous = results.get(stepId);
        results.set(stepId, { stepId, result, note: note ?? previous?.note ?? '', updatedAt: at });
      },
      retain(sessionId, keep) {
        open();
        const kept = new Set(keep);
        const results = reviewResults.get(sessionId);
        for (const stepId of [...(results?.keys() ?? [])]) if (!kept.has(stepId)) results?.delete(stepId);
      },
    },
    reviewSubmissions: {
      list(sessionId) {
        open();
        return reviewSubmissions.filter((row) => row.submission.sessionId === sessionId).map(copy);
      },
      get(id) {
        open();
        const found = reviewSubmissions.find((row) => row.submission.id === id);
        return found ? copy(found) : null;
      },
      insert(row) {
        open();
        requireSession(row.submission.sessionId);
        if (reviewSubmissions.some((stored) => stored.submission.id === row.submission.id))
          throw suiteError('INTERNAL', `A review submission ${row.submission.id} is already stored`);
        reviewSubmissions.push(copy(row));
      },
      update(submission) {
        open();
        const found = reviewSubmissions.find((row) => row.submission.id === submission.id);
        if (!found) throw suiteError('NOT_FOUND', `No review submission with id ${submission.id}`);
        // Only the parts and the state change, as the SQLite store's UPDATE writes them.
        const { review, record, comment, external, unapproved, state, error } = copy(submission);
        Object.assign(found.submission, { review, record, comment, external, unapproved, state, error });
      },
    },
    reviewEvidence: {
      insert(row) {
        open();
        requireSession(row.sessionId);
        if (reviewEvidence.has(row.id)) throw suiteError('INTERNAL', `Evidence ${row.id} is stored already`);
        reviewEvidence.set(row.id, copy(row));
      },
      list(sessionId) {
        open();
        return [...reviewEvidence.values()]
          .filter((row) => row.sessionId === sessionId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
          .map(copy);
      },
      get(id) {
        open();
        const found = reviewEvidence.get(id);
        return found ? copy(found) : null;
      },
      remove(id) {
        open();
        reviewEvidence.delete(id);
        // As the SQLite store's ON DELETE SET NULL.
        for (const note of reviewNotes.values()) if (note.evidenceId === id) note.evidenceId = null;
        for (const record of [...reviewCaptures.values(), ...reviewFindings.values()])
          if (record.evidenceId === id) record.evidenceId = null;
      },
      totalBytes() {
        open();
        return [...reviewEvidence.values()].reduce((sum, row) => sum + row.bytes, 0);
      },
      olderThan(before) {
        open();
        return oldestFirst(
          [...reviewEvidence.values()].filter((row) => closedBefore(row.sessionId, before)),
        ).map(copy);
      },
      orphans(ids) {
        open();
        return ids.filter((id) => !reviewEvidence.has(id));
      },
    },
    reviewNotes: {
      insert(row) {
        open();
        requireSession(row.sessionId);
        if (reviewNotes.has(row.id)) throw suiteError('INTERNAL', `A note ${row.id} is stored already`);
        reviewNotes.set(row.id, copy(row));
      },
      list(sessionId) {
        open();
        return [...reviewNotes.values()]
          .filter((row) => row.sessionId === sessionId)
          .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
          .map(copy);
      },
      get(id) {
        open();
        const found = reviewNotes.get(id);
        return found ? copy(found) : null;
      },
      update(row) {
        open();
        const found = reviewNotes.get(row.id);
        if (!found) throw suiteError('NOT_FOUND', `No note with id ${row.id}`);
        Object.assign(found, { kind: row.kind, text: row.text });
      },
      remove(id) {
        open();
        reviewNotes.delete(id);
      },
    },
    reviewCaptures: {
      insert(row) {
        open();
        requireSession(row.sessionId);
        if (reviewCaptures.has(row.id)) throw suiteError('INTERNAL', `A capture ${row.id} is stored already`);
        reviewCaptures.set(row.id, copy(row));
      },
      list(sessionId) {
        open();
        return ofSession(reviewCaptures, sessionId).map(copy);
      },
      summaries(sessionId) {
        open();
        return ofSession(reviewCaptures, sessionId).map(captureSummary);
      },
      get(id) {
        open();
        const found = reviewCaptures.get(id);
        return found ? copy(found) : null;
      },
      remove(id) {
        open();
        reviewCaptures.delete(id);
        for (const finding of reviewFindings.values()) if (finding.captureId === id) finding.captureId = null;
      },
      totalBytes() {
        open();
        return [...reviewCaptures.values()].reduce((sum, row) => sum + row.bytes, 0);
      },
      removeClosedBefore(before) {
        open();
        return removeClosed(reviewCaptures, before);
      },
    },
    reviewFindings: {
      insert(row) {
        open();
        requireSession(row.sessionId);
        if (reviewFindings.has(row.id)) throw suiteError('INTERNAL', `A finding ${row.id} is stored already`);
        reviewFindings.set(row.id, copy(row));
      },
      summaries(sessionId) {
        open();
        return ofSession(reviewFindings, sessionId).map(findingSummary);
      },
      get(id) {
        open();
        const found = reviewFindings.get(id);
        return found ? copy(found) : null;
      },
      count(sessionId) {
        open();
        return ofSession(reviewFindings, sessionId).length;
      },
      addPost(id, post) {
        open();
        const found = reviewFindings.get(id);
        if (!found) throw suiteError('NOT_FOUND', `Finding ${id} not found`);
        found.posted.push({ ...post });
      },
      remove(id) {
        open();
        reviewFindings.delete(id);
      },
      diff(diffId) {
        open();
        const found = oldestFirst(reviewFindings.values()).find((row) => row.diff?.id === diffId);
        return found?.diff ? copy(found.diff) : null;
      },
      totalBytes() {
        open();
        return [...reviewFindings.values()].reduce((sum, row) => sum + row.bytes, 0);
      },
      removeClosedBefore(before) {
        open();
        return removeClosed(reviewFindings, before);
      },
    },
    reviewBrowseHosts: {
      list(repository) {
        open();
        return (browseHosts.get(repoKey(repository)) ?? [])
          .toSorted((a, b) => a.at.localeCompare(b.at) || a.host.localeCompare(b.host) || a.port - b.port)
          .map(({ host, port }) => ({ host, port }));
      },
      add(repository, target, at) {
        open();
        const hosts = browseHosts.get(repoKey(repository)) ?? [];
        if (!hosts.some((h) => h.host === target.host && h.port === target.port))
          hosts.push({ host: target.host, port: target.port, at });
        browseHosts.set(repoKey(repository), hosts);
      },
      remove(repository, target) {
        open();
        const hosts = browseHosts.get(repoKey(repository)) ?? [];
        browseHosts.set(
          repoKey(repository),
          hosts.filter((h) => h.host !== target.host || h.port !== target.port),
        );
      },
    },
    sync: {
      config: {
        get() {
          open();
          return syncConfig === null ? null : copy(syncConfig);
        },
        set(config) {
          open();
          syncConfig = copy(config);
        },
        clear() {
          open();
          syncConfig = null;
        },
      },
      entities: {
        get(kind, id) {
          open();
          const found = syncEntities.get(`${kind}/${id}`);
          return found ? copy(found) : null;
        },
        all() {
          open();
          return [...syncEntities.values()]
            .sort((a, b) =>
              a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
            )
            .map(copy);
        },
        set(entity) {
          open();
          syncEntities.set(`${entity.kind}/${entity.id}`, copy(entity));
        },
        delete(kind, id) {
          open();
          syncEntities.delete(`${kind}/${id}`);
        },
        clear() {
          open();
          syncEntities.clear();
        },
      },
      items: {
        list() {
          open();
          return [...syncItems].sort(byAt).map(copy);
        },
        add(item) {
          open();
          syncItems = [...syncItems.filter((existing) => existing.id !== item.id), copy(item)]
            .sort(byAt)
            .slice(-SYNC_ITEMS_KEPT);
        },
        remove(ids) {
          open();
          syncItems = syncItems.filter((item) => !ids.includes(item.id));
        },
        clear() {
          open();
          syncItems = [];
        },
      },
      clear() {
        open();
        syncConfig = null;
        syncEntities.clear();
        syncItems = [];
      },
    },
    close() {
      closed = true;
    },
  });
}
