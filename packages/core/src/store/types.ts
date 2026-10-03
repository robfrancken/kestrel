import type {
  ConnectionConfig,
  ConnectionGroup,
  Draft,
  HistoryEntry,
  HistoryQuery,
  KnownHost,
  SavedQuery,
  SavedQueryFolder,
  SecretKey,
  SettingKey,
  Settings,
  WorkspaceState,
} from '@freetable/contracts';

/**
 * The app database (spec 02 §6.1, 01 §4.6). Synchronous: it runs on the core's main thread, and every call must
 * finish in under 5 ms at p95 (full-text history search: 50 ms). WP 1.7 implements it on SQLite; `memory.ts` is a
 * complete in-memory version for tests.
 */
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
  close(): void;
}
