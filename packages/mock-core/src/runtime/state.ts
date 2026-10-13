import {
  CodeScratchpadSchema,
  CodeSharedScratchpadSchema,
  ConnectionStateSchema,
  defaultSettings,
  DraftSchema,
  suiteError,
  HistoryEntrySchema,
  ProjectFileSchema,
  ProjectLinkRefSchema,
  ProjectSchema,
  SavedQueryFolderSchema,
  SavedQuerySchema,
  ServerSchema,
  ServerSecretKeySchema,
  SettingsSchema,
  WorkspaceStateSchema,
  type BroadcastEvent,
  type CodeScratchpad,
  type ConnectionConfig,
  type ConnectionGroup,
  type ConsoleEntry,
  type Draft,
  type EventPayload,
  type HistoryEntry,
  type KnownHost,
  type ObjectRef,
  type ProjectFile,
  type ProjectLinkRef,
  type RoutedEvent,
  type SavedQuery,
  type SavedQueryFolder,
  type Server,
  type ServerSecretKey,
  type Settings,
  type WorkspaceState,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { seedCode, seedSharedFiles } from '../applets/code/fixtures';
import type { SharedFile } from '../applets/code/scratchpads';
import { FIXTURE_CONNECTIONS, FIXTURE_GROUPS, FIXTURE_KNOWN_HOSTS } from '../fixtures/connections';
import { asMockEngine } from '../fixtures/engines';
import { addHugeObjects } from '../fixtures/huge';
import { FIXTURE_FOLDERS, FIXTURE_HISTORY, FIXTURE_SAVED_QUERIES } from '../fixtures/library';
import { seedProjects } from '../fixtures/projects';
import type { Scenario } from '../fixtures/scenarios';
import { buildServer, schemaKey, type MockRelation, type MockServer } from '../fixtures/servers';
import type { OpenConnection } from './connections';
import { JobStore } from './jobs';
import { arrayOf, createPersistence, objectOf, stringValue, type StorageLike } from './persist';
import { linkTarget, type ProjectRecord } from './projects';
import { PromptStore } from './prompts';
import { hashString, seededRng, uuidv7, type Rng } from './random';
import { ResultStore } from './results';
import type { Run } from './runner';
import { TokenStore } from './safety';

/** How the mock reaches windows: bound to the RPC server once it exists. */
export interface MockEvents {
  broadcast<E extends BroadcastEvent>(event: E, payload: EventPayload<E>): void;
  toOrigin<E extends RoutedEvent>(origin: OriginPort, event: E, payload: EventPayload<E>): void;
}

export interface MockStateOptions {
  scenario: Scenario;
  storage: StorageLike | null;
  now: () => Date;
}

type PersistedSlice =
  | 'settings'
  | 'history'
  | 'savedQueries'
  | 'workspaces'
  | 'drafts'
  | 'uiState'
  | 'projects'
  | 'servers'
  | 'codeScratchpads';

const ProjectsSliceSchema = objectOf({
  records: ProjectSchema.pick({
    id: true,
    name: true,
    rootPath: true,
    color: true,
    environments: true,
    detected: true,
  }).array(),
  links: ProjectLinkRefSchema.array(),
  files: arrayOf(objectOf({ rootPath: stringValue, file: ProjectFileSchema })),
});

const ServersSliceSchema = objectOf({
  servers: ServerSchema.array(),
  secrets: arrayOf(objectOf({ serverId: stringValue, keys: ServerSecretKeySchema.array() })),
});

const CodeSliceSchema = objectOf({
  scratchpads: CodeScratchpadSchema.array(),
  shared: arrayOf(
    objectOf({
      rootPath: stringValue,
      files: CodeSharedScratchpadSchema.pick({ fileName: true, code: true, updatedAt: true }).array(),
    }),
  ),
});

/** Work that must stop when a window goes away or the mock closes (an applet's runs, for instance). */
export interface MockLifecycle {
  readonly released: Array<(origin: OriginPort) => void>;
  readonly closed: Array<() => void>;
}

const UiStateSchema = {
  safeParse: (value: unknown): { success: true; data: Record<string, unknown> } | { success: false } =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { success: true, data: value as Record<string, unknown> }
      : { success: false },
};

/** Everything the mock core holds. Handlers read and change it through `ctx.mock`. */
export class MockState {
  readonly scenario: Scenario;
  readonly now: () => Date;
  readonly rng: Rng;
  events: MockEvents = { broadcast: () => undefined, toOrigin: () => undefined };

  settings: Settings;
  readonly connections = new Map<string, ConnectionConfig>();
  readonly groups = new Map<string, ConnectionGroup>();
  knownHosts: KnownHost[];
  /** host:port keys accepted once in this mock session. */
  readonly acceptedHostKeys = new Set<string>();
  history: HistoryEntry[];
  readonly savedQueries = new Map<string, SavedQuery>();
  readonly folders = new Map<string, SavedQueryFolder>();
  readonly workspaces = new Map<string, WorkspaceState>();
  readonly drafts = new Map<string, Draft>();
  readonly uiState: Map<string, unknown>;
  /** A pretend file system for exportFile and importFile. */
  readonly files = new Map<string, string>();
  /** Mock database servers, per connection (not saved Servers: see savedServers). */
  readonly servers = new Map<string, MockServer>();
  readonly projectRecords = new Map<string, ProjectRecord>();
  projectLinks: ProjectLinkRef[] = [];
  /** Project files projects.writeFile wrote, by root path. */
  readonly projectFiles = new Map<string, ProjectFile>();
  /** Saved Servers (suite integration design §3.5). */
  readonly savedServers = new Map<string, Server>();
  /** Which secrets each saved Server has stored; the mock never keeps the values. */
  readonly serverSecretsSet = new Map<string, Set<ServerSecretKey>>();
  readonly open = new Map<string, OpenConnection>();
  readonly runs = new Map<string, Run>();
  /** The code applet's personal scratchpads (run-code design §4). */
  readonly codeScratchpads = new Map<string, CodeScratchpad>();
  /** Shared scratchpads: the files in each folder's .<executableName>/code/, by root path, then file name. */
  readonly codeSharedFiles = new Map<string, Map<string, SharedFile>>();
  readonly lifecycle: MockLifecycle = { released: [], closed: [] };
  readonly results: ResultStore;
  readonly jobs: JobStore;
  readonly prompts: PromptStore;
  readonly tokens: TokenStore;
  private readonly persistence;
  private counter = 0;

  constructor(options: MockStateOptions) {
    this.scenario = options.scenario;
    this.now = options.now;
    this.rng = seededRng(hashString(options.scenario.name));
    this.persistence = createPersistence(options.storage, options.scenario.name);
    const fixtures = options.scenario.fixtures;
    if (fixtures) {
      for (const c of FIXTURE_CONNECTIONS) this.connections.set(c.id, structuredClone(c));
      for (const g of FIXTURE_GROUPS) this.groups.set(g.id, structuredClone(g));
    }
    this.knownHosts = fixtures ? structuredClone(FIXTURE_KNOWN_HOSTS) : [];
    this.settings = this.persistence.load('settings', SettingsSchema) ?? defaultSettings();
    this.history =
      this.persistence.load('history', HistoryEntrySchema.array()) ??
      (fixtures ? structuredClone(FIXTURE_HISTORY) : []);
    const library =
      this.persistence.load(
        'savedQueries',
        objectOf({ queries: SavedQuerySchema.array(), folders: SavedQueryFolderSchema.array() }),
      ) ??
      (fixtures
        ? { queries: FIXTURE_SAVED_QUERIES, folders: FIXTURE_FOLDERS }
        : { queries: [], folders: [] });
    for (const query of library.queries) this.savedQueries.set(query.id, structuredClone(query));
    for (const folder of library.folders) this.folders.set(folder.id, structuredClone(folder));
    for (const state of this.persistence.load('workspaces', WorkspaceStateSchema.array()) ?? [])
      this.workspaces.set(state.windowId, state);
    for (const draft of this.persistence.load('drafts', DraftSchema.array()) ?? [])
      this.drafts.set(draft.tabId, draft);
    this.uiState = new Map(Object.entries(this.persistence.load('uiState', UiStateSchema) ?? {}));
    this.loadProjectsAndServers();
    this.results = new ResultStore(this);
    this.jobs = new JobStore(this);
    this.prompts = new PromptStore(this);
    this.tokens = new TokenStore(this);
  }

  /** Projects and saved Servers from storage, else the scenario's; links whose target is gone are dropped, as at core start-up. */
  private loadProjectsAndServers(): void {
    const projects = this.persistence.load('projects', ProjectsSliceSchema);
    const servers = this.persistence.load('servers', ServersSliceSchema);
    if (!projects && !servers && this.scenario.projects) seedProjects(this);
    for (const record of projects?.records ?? []) this.projectRecords.set(record.id, record);
    this.projectLinks.push(...(projects?.links ?? []));
    for (const { rootPath, file } of projects?.files ?? []) this.projectFiles.set(rootPath, file);
    for (const server of servers?.servers ?? []) this.savedServers.set(server.id, server);
    for (const { serverId, keys } of servers?.secrets ?? [])
      this.serverSecretsSet.set(serverId, new Set(keys));
    this.loadCode();
    this.projectLinks = this.projectLinks.filter(
      (link) => this.projectRecords.has(link.projectId) && linkTarget(this, link) !== undefined,
    );
  }

  /** Scratchpads and shared files from storage, else the folders' files and the scenario's scratchpads. */
  private loadCode(): void {
    const saved = this.persistence.load('codeScratchpads', CodeSliceSchema);
    if (!saved) {
      seedSharedFiles(this);
      if (this.scenario.code) seedCode(this);
      return;
    }
    for (const pad of saved.scratchpads) this.codeScratchpads.set(pad.id, pad);
    for (const { rootPath, files } of saved.shared)
      this.codeSharedFiles.set(
        rootPath,
        new Map(files.map(({ fileName, code, updatedAt }) => [fileName, { code, updatedAt }])),
      );
  }

  /** A UUIDv7 for a persisted entity (spec 02 §1). */
  id(): string {
    return uuidv7(this.now().getTime(), this.rng);
  }

  /** An opaque runtime id: run-1, result-2… */
  runtimeId(prefix: string): string {
    return `${prefix}-${++this.counter}`;
  }

  iso(): string {
    return this.now().toISOString();
  }

  /** Writes a persisted slice to storage. */
  persist(slice: PersistedSlice): void {
    switch (slice) {
      case 'settings':
        return this.persistence.save('settings', this.settings);
      case 'history':
        return this.persistence.save('history', this.history);
      case 'savedQueries':
        return this.persistence.save('savedQueries', {
          queries: [...this.savedQueries.values()],
          folders: [...this.folders.values()],
        });
      case 'workspaces':
        return this.persistence.save('workspaces', [...this.workspaces.values()]);
      case 'drafts':
        return this.persistence.save('drafts', [...this.drafts.values()]);
      case 'uiState':
        return this.persistence.save('uiState', Object.fromEntries(this.uiState));
      case 'projects':
        return this.persistence.save('projects', {
          records: [...this.projectRecords.values()],
          links: this.projectLinks,
          files: [...this.projectFiles].map(([rootPath, file]) => ({ rootPath, file })),
        });
      case 'servers':
        return this.persistence.save('servers', {
          servers: [...this.savedServers.values()],
          secrets: [...this.serverSecretsSet].map(([serverId, keys]) => ({ serverId, keys: [...keys] })),
        });
      case 'codeScratchpads':
        return this.persistence.save('codeScratchpads', {
          scratchpads: [...this.codeScratchpads.values()],
          shared: [...this.codeSharedFiles].map(([rootPath, files]) => ({
            rootPath,
            files: [...files].map(([fileName, file]) => ({ fileName, ...file })),
          })),
        });
    }
  }

  connection(id: string): ConnectionConfig {
    const connection = this.connections.get(id);
    if (!connection) throw suiteError('NOT_FOUND', `Connection ${id} not found`);
    return connection;
  }

  /** The connection's databases, built on first use. */
  server(connectionId: string): MockServer {
    let server = this.servers.get(connectionId);
    if (!server) {
      const connection = this.connection(connectionId);
      server = buildServer(connectionId, asMockEngine(connection.engine));
      if (this.scenario.huge && connection.engine === 'postgres') addHugeObjects(server);
      this.servers.set(connectionId, server);
    }
    return server;
  }

  /** An open, ready connection; NOT_FOUND otherwise. */
  ready(connectionId: string): OpenConnection {
    this.connection(connectionId);
    const open = this.open.get(connectionId);
    if (open?.state !== 'ready')
      throw suiteError('NOT_FOUND', `Connection ${connectionId} is not open`, {
        hint: 'Open the connection first.',
        // Lets a window reopen the connection and retry (spec 01 §9), like the real core.
        data: { reason: 'notOpen', connectionId },
      });
    return open;
  }

  /** The table or view a ref names; QUERY_ERROR like the database would raise when it doesn't exist. */
  relation(ref: ObjectRef): MockRelation {
    const open = this.ready(ref.connectionId);
    const database = open.server.databases.get(ref.database ?? open.server.defaultDatabase);
    const relation = database?.schemas.get(schemaKey(ref.schema))?.relations.get(ref.name);
    if (!relation) throw suiteError('NOT_FOUND', `${ref.kind} "${ref.name}" not found`);
    return relation;
  }

  /** Records a statement in the console log (spec 02 §5.20). */
  console(entry: Omit<ConsoleEntry, 'id'>): void {
    this.events.broadcast('console.entry', { ...entry, id: this.runtimeId('console') });
  }

  /** Broadcasts a connection's state (spec 02 §5.4). */
  connectionState(open: OpenConnection, detail?: string): void {
    this.events.broadcast('connection.state', {
      connectionId: open.connectionId,
      state: ConnectionStateSchema.parse(open.state),
      error: open.error,
      ...(detail === undefined ? {} : { detail }),
    });
  }
}
