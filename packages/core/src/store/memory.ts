import {
  defaultSettings,
  ftError,
  parseSettingValue,
  type ConnectionConfig,
  type ConnectionGroup,
  type Draft,
  type HistoryEntry,
  type KnownHost,
  type SavedQuery,
  type SavedQueryFolder,
  type SecretKey,
  type Settings,
  type WorkspaceState,
} from '@freetable/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { AppStore } from './types';

export interface MemoryStoreOptions {
  /** ISO timestamp source; tests pin it. */
  now?: () => string;
  /** Id source for history entries and known hosts; UUIDv7 by default. */
  newId?: () => string;
}

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

/**
 * A complete in-memory AppStore (spec 02 §6.1), used by tests and by the core until WP 1.7's SQLite store lands.
 * Everything going in and out is copied, so callers can't change stored state by mutating what they hold.
 * Deleting a connection also deletes its secrets, as the SQLite store's foreign keys will.
 */
export function createMemoryStore(options: MemoryStoreOptions = {}): AppStore {
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? (() => uuidv7());
  const copy = <T>(value: T): T => structuredClone(value);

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
  let closed = false;

  const open = (): void => {
    if (closed) throw ftError('INTERNAL', 'The app store is closed');
  };
  const secretId = (connectionId: string, key: SecretKey): string => `${connectionId}\u0000${key}`;
  const secretKeys = (connectionId: string): SecretKey[] =>
    [...secrets.keys()]
      .filter((id) => id.startsWith(`${connectionId}\u0000`))
      .map((id) => id.slice(connectionId.length + 1) as SecretKey)
      .sort();
  const withSecrets = (config: Omit<ConnectionConfig, 'storedSecrets'>): ConnectionConfig => ({
    ...copy(config),
    storedSecrets: secretKeys(config.id),
  });

  return {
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
        const added: KnownHost = { ...copy(entry), id: newId(), addedAt: now(), source: 'freetable' };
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
    close() {
      closed = true;
    },
  };
}
