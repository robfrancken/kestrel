import {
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
  SuiteNotificationSchema,
  TimelineEventSchema,
  ThemeFileSchema,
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
  type Site,
  type Server,
  type ServerSecretKey,
  type Settings,
  type SuiteNotification,
  type TimelineEvent,
  type ThemeFile,
  type WorkspaceState,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { FIXTURE_CONNECTIONS, FIXTURE_GROUPS, FIXTURE_KNOWN_HOSTS } from '../fixtures/connections';
import { asMockEngine } from '../fixtures/engines';
import { addDiagramObjects } from '../fixtures/er';
import { addHugeObjects } from '../fixtures/huge';
import { FIXTURE_FOLDERS, FIXTURE_HISTORY, FIXTURE_SAVED_QUERIES } from '../fixtures/library';
import { seedProjects } from '../fixtures/projects';
import type { Scenario } from '../fixtures/scenarios';
import { buildServer, schemaKey, type MockRelation, type MockServer } from '../fixtures/servers';
import { seedThemes } from '../fixtures/themes';
import type { OpenConnection } from './connections';
import { JobStore } from './jobs';
import {
  arrayOf,
  createPersistence,
  objectOf,
  stringValue,
  type StorageLike,
  type Validator,
} from './persist';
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

/** A site as capture.* sees it: its slug, its kind, and the main site a branch site belongs to. */
export interface MockSiteFacts {
  slug: string;
  kind: Site['kind'];
  mainSiteId: string | null;
}

/**
 * An applet's state set-up (src/applets/<id>/state.ts, found by discovery like its handlers): restores its slices or
 * seeds them, after Projects and Servers and before links to missing targets are dropped.
 */
export type MockAppletSetup = (mock: MockState) => void;

export interface MockStateOptions {
  scenario: Scenario;
  storage: StorageLike | null;
  now: () => Date;
  applets?: readonly MockAppletSetup[];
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
  | 'timeline'
  | 'notifications'
  | 'themes';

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

const ThemesSliceSchema = arrayOf(objectOf({ stem: stringValue, file: ThemeFileSchema }));

const ServersSliceSchema = objectOf({
  servers: ServerSchema.array(),
  secrets: arrayOf(objectOf({ serverId: stringValue, keys: ServerSecretKeySchema.array() })),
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
  readonly codeSharedFiles = new Map<string, Map<string, { code: string; updatedAt: string }>>();
  /** The Project timeline (suite principles §6), oldest first; seq orders it as the core's does. */
  timeline: { seq: number; event: TimelineEvent }[] = [];
  timelineSeq = 0;
  /** In-app notifications (§7), newest first. */
  notifications: SuiteNotification[] = [];
  /** app.openInEditor calls: the mock records them instead of starting an editor. */
  readonly editorCalls: { path: string; line: number; column: number }[] = [];
  /** Custom theme files (theming design §5), by file stem: the mock's pretend themes folder. */
  readonly customThemes = new Map<string, ThemeFile>();
  readonly lifecycle: MockLifecycle = { released: [], closed: [] };
  /**
   * Project link targets of later applets, by `<applet>/<kind>` (`sites/site`): each applet's state set-up registers
   * how its kind resolves, so linkTarget needs no import of the applet.
   */
  readonly linkTargets = new Map<string, (targetId: string) => { name: string } | undefined>();
  /**
   * Capture and snapshot design §8: a site as capture.* sees it, registered by the sites applet's state set-up so the
   * shared handlers import no applet. Undefined for an unknown site.
   */
  siteFacts: (siteId: string) => MockSiteFacts | undefined = () => undefined;
  readonly results: ResultStore;
  readonly jobs: JobStore;
  readonly prompts: PromptStore;
  readonly tokens: TokenStore;
  private readonly persistence;
  /** Applet slices: how each one is written. */
  private readonly appletSlices = new Map<string, () => unknown>();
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
    const themes = this.persistence.load('themes', ThemesSliceSchema);
    if (themes) for (const { stem, file } of themes) this.customThemes.set(stem, file);
    else if (this.scenario.customThemes) seedThemes(this);
    this.loadProjectsAndServers(options.applets ?? []);
    this.results = new ResultStore(this);
    this.jobs = new JobStore(this);
    this.prompts = new PromptStore(this);
    this.tokens = new TokenStore(this);
  }

  /** Projects and saved Servers from storage, else the scenario's; links whose target is gone are dropped, as at core start-up. */
  private loadProjectsAndServers(applets: readonly MockAppletSetup[]): void {
    const projects = this.persistence.load('projects', ProjectsSliceSchema);
    const servers = this.persistence.load('servers', ServersSliceSchema);
    const timeline = this.persistence.load('timeline', TimelineEventSchema.array());
    const notifications = this.persistence.load('notifications', SuiteNotificationSchema.array());
    if (!projects && !servers && this.scenario.projects) seedProjects(this);
    if (timeline) this.timeline = timeline.map((event, index) => ({ seq: index + 1, event }));
    this.timelineSeq = this.timeline.length;
    if (notifications) this.notifications = notifications;
    for (const record of projects?.records ?? []) this.projectRecords.set(record.id, record);
    this.projectLinks.push(...(projects?.links ?? []));
    for (const { rootPath, file } of projects?.files ?? []) this.projectFiles.set(rootPath, file);
    for (const server of servers?.servers ?? []) this.savedServers.set(server.id, server);
    for (const { serverId, keys } of servers?.secrets ?? [])
      this.serverSecretsSet.set(serverId, new Set(keys));
    for (const setup of applets) setup(this);
    this.projectLinks = this.projectLinks.filter(
      (link) => this.projectRecords.has(link.projectId) && linkTarget(this, link) !== undefined,
    );
  }

  /**
   * Registers an applet's persisted slice: `persist(name)` will store `write()`. Returns what storage holds, if it is
   * valid; the applet seeds the slice otherwise.
   */
  appletSlice<T>(name: string, schema: Validator<T>, write: () => unknown): T | undefined {
    this.appletSlices.set(name, write);
    return this.persistence.load(name, schema);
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

  /** Writes a persisted slice (or an applet's, by name) to storage. */
  persist(slice: PersistedSlice | (string & {})): void {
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
      case 'timeline':
        return this.persistence.save(
          'timeline',
          this.timeline.filter((row) => this.projectRecords.has(row.event.projectId)).map((row) => row.event),
        );
      case 'notifications':
        return this.persistence.save('notifications', this.notifications);
      case 'themes':
        return this.persistence.save(
          'themes',
          [...this.customThemes].map(([stem, file]) => ({ stem, file })),
        );
      case 'servers':
        return this.persistence.save('servers', {
          servers: [...this.savedServers.values()],
          secrets: [...this.serverSecretsSet].map(([serverId, keys]) => ({ serverId, keys: [...keys] })),
        });
      default: {
        const write = this.appletSlices.get(slice);
        if (write) this.persistence.save(slice, write());
      }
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
      if (this.scenario.erDiagram && connection.engine === 'postgres') addDiagramObjects(server);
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
