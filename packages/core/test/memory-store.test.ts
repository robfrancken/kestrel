import type { ConnectionConfig, HistoryEntry, SavedQuery } from '@suite/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { createMemoryStore, type AppStore } from '../src';

let clock = '2026-10-02T10:00:00.000Z';
let ids = 0;
let store: AppStore;
beforeEach(() => {
  clock = '2026-10-02T10:00:00.000Z';
  ids = 0;
  store = createMemoryStore({ now: () => clock, newId: () => `id-${++ids}` });
});

const connection = (
  id: string,
  extra: Partial<ConnectionConfig> = {},
): Omit<ConnectionConfig, 'storedSecrets'> => ({
  id,
  name: `conn ${id}`,
  engine: 'postgres',
  groupId: null,
  order: 0,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  createdAt: clock,
  updatedAt: clock,
  lastUsedAt: null,
  ...extra,
});

const entry = (executedAt: string, extra: Partial<HistoryEntry> = {}): Omit<HistoryEntry, 'id'> => ({
  connectionId: 'c1',
  connectionName: 'one',
  database: null,
  sql: 'SELECT 1',
  executedAt,
  durationMs: 1,
  status: 'ok',
  rowCount: 1,
  rowsAffected: null,
  errorMessage: null,
  origin: 'editor',
  ...extra,
});

describe('memory store: connections, groups and secrets', () => {
  it('saves connections, reports stored secret keys, and never stores storedSecrets itself', () => {
    store.connections.save({ ...connection('c1'), storedSecrets: ['dbPassword'] } as ConnectionConfig);
    expect(store.connections.get('c1')?.storedSecrets).toEqual([]);
    store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'keychain' });
    store.secrets.set('c1', 'sshPassword:0', { ciphertext: 'def', backend: 'keychain' });
    expect(store.connections.get('c1')?.storedSecrets).toEqual(['dbPassword', 'sshPassword:0']);
    store.secrets.set('c1', 'sshPassword:0', null);
    expect(store.secrets.keys('c1')).toEqual(['dbPassword']);
  });

  it('copies data in and out', () => {
    const saved = store.connections.save(connection('c1'));
    saved.name = 'mutated';
    expect(store.connections.get('c1')?.name).toBe('conn c1');
  });

  it('deletes a connection with its secrets, and copies secrets for duplicates', () => {
    store.connections.save(connection('c1'));
    store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'b' });
    store.secrets.copy('c1', 'c2');
    store.connections.delete('c1');
    expect(store.connections.get('c1')).toBeNull();
    expect(store.secrets.get('c1', 'dbPassword')).toBeNull();
    expect(store.secrets.get('c2', 'dbPassword')).toEqual({ ciphertext: 'abc', backend: 'b' });
  });

  it('touches, moves and orders connections', () => {
    store.connections.save(connection('b', { order: 2 }));
    store.connections.save(connection('a', { order: 1 }));
    clock = '2026-10-02T11:00:00.000Z';
    store.connections.touch('a');
    store.connections.move([{ id: 'b', groupId: 'g1', order: 0 }]);
    expect(store.connections.list().map((c) => [c.id, c.groupId, c.lastUsedAt])).toEqual([
      ['b', 'g1', null],
      ['a', null, '2026-10-02T11:00:00.000Z'],
    ]);
  });

  it('moves child groups and connections when a group is deleted', () => {
    store.groups.save({ id: 'g1', name: 'Work', parentId: null, order: 0, collapsed: false });
    store.groups.save({ id: 'g2', name: 'Prod', parentId: 'g1', order: 0, collapsed: false });
    store.connections.save(connection('c1', { groupId: 'g1' }));
    store.groups.delete('g1', null);
    expect(store.groups.list()).toEqual([
      { id: 'g2', name: 'Prod', parentId: null, order: 0, collapsed: false },
    ]);
    expect(store.connections.get('c1')?.groupId).toBeNull();
    store.groups.reorder([{ id: 'g2', parentId: null, order: 5 }]);
    expect(store.groups.list()[0]?.order).toBe(5);
  });

  it('adds known hosts with an id, a timestamp and source suite', () => {
    const added = store.knownHosts.add({
      host: 'h',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:x',
    });
    expect(added).toEqual({
      id: 'id-1',
      host: 'h',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:x',
      addedAt: clock,
      source: 'suite',
    });
    expect(store.knownHosts.find('h', 22)).toHaveLength(1);
    expect(store.knownHosts.find('h', 2222)).toHaveLength(0);
    store.knownHosts.remove('id-1');
    expect(store.knownHosts.list()).toEqual([]);
  });
});

describe('memory store: history', () => {
  beforeEach(() => {
    store.history.add(entry('2026-10-01T00:00:00.000Z', { sql: 'SELECT * FROM users' }));
    store.history.add(entry('2026-10-02T00:00:00.000Z', { sql: 'DELETE FROM users', status: 'error' }));
    store.history.add(entry('2026-10-02T05:00:00.000Z', { connectionId: 'c2', sql: 'select 2' }));
  });

  it('searches newest first by text, connection, status and cursor', () => {
    expect(store.history.search({ limit: 10 }).map((e) => e.sql)).toEqual([
      'select 2',
      'DELETE FROM users',
      'SELECT * FROM users',
    ]);
    expect(store.history.search({ text: 'USERS', limit: 10 })).toHaveLength(2);
    expect(store.history.search({ connectionId: 'c2', limit: 10 })).toHaveLength(1);
    expect(store.history.search({ status: 'error', limit: 10 })[0]?.sql).toBe('DELETE FROM users');
    expect(store.history.search({ before: '2026-10-02T00:00:00.000Z', limit: 10 })[0]?.sql).toBe(
      'SELECT * FROM users',
    );
    expect(store.history.search({ limit: 1 })).toHaveLength(1);
  });

  it('prunes by age and count, with 0 meaning no limit', () => {
    clock = '2026-10-03T00:00:00.000Z';
    expect(store.history.prune({ maxEntries: 0, retentionDays: 0 })).toBe(0);
    expect(store.history.prune({ maxEntries: 0, retentionDays: 1 })).toBe(1);
    expect(store.history.prune({ maxEntries: 1, retentionDays: 0 })).toBe(1);
    expect(store.history.search({ limit: 10 }).map((e) => e.sql)).toEqual(['select 2']);
  });

  it('deletes by id and clears by connection or entirely', () => {
    const [newest] = store.history.search({ limit: 1 });
    store.history.delete([newest?.id ?? '']);
    expect(store.history.search({ limit: 10 })).toHaveLength(2);
    store.history.clear('c1');
    expect(store.history.search({ limit: 10 })).toHaveLength(0);
  });
});

describe('memory store: saved queries, workspace, drafts, settings, uiState', () => {
  const query = (id: string, folderId: string | null): SavedQuery => ({
    id,
    name: id,
    sql: 'SELECT 1',
    folderId,
    connectionId: null,
    order: 0,
    createdAt: clock,
    updatedAt: clock,
  });

  it("moves a deleted folder's queries and subfolders to its parent", () => {
    store.savedQueries.saveFolder({ id: 'f1', name: 'Top', parentId: null, order: 0 });
    store.savedQueries.saveFolder({ id: 'f2', name: 'Inner', parentId: 'f1', order: 0 });
    store.savedQueries.save(query('q1', 'f2'));
    store.savedQueries.deleteFolder('f2');
    expect(store.savedQueries.list().queries[0]?.folderId).toBe('f1');
    store.savedQueries.saveFolder({ id: 'f3', name: 'Child', parentId: 'f1', order: 1 });
    store.savedQueries.deleteFolder('f1');
    expect(store.savedQueries.list()).toEqual({
      queries: [query('q1', null)],
      folders: [{ id: 'f3', name: 'Child', parentId: null, order: 1 }],
    });
    store.savedQueries.move([{ id: 'q1', folderId: 'f3', order: 4 }]);
    expect(store.savedQueries.list().queries[0]).toMatchObject({ folderId: 'f3', order: 4 });
    store.savedQueries.delete('q1');
    expect(store.savedQueries.list().queries).toEqual([]);
  });

  it('keeps workspaces per window and drafts per tab', () => {
    const layout = {
      sidebarWidth: 260,
      rightPanel: { open: false, width: 320, view: null },
      bottomPanel: { open: false, height: 200, view: null },
    };
    const state = {
      windowId: 'w2',
      activeApplet: 'database',
      database: { activeConnectionId: null, connections: [], layout },
      applets: { code: { layout, data: { project: 'shop' } } },
      activeProject: null,
    };
    store.workspace.save(state);
    store.workspace.save({ ...state, windowId: 'w1' });
    expect(store.workspace.listWindows()).toEqual(['w1', 'w2']);
    expect(store.workspace.load('w2')).toEqual(state);
    store.workspace.deleteWindow('w2');
    expect(store.workspace.load('w2')).toBeNull();
    const draft = { tabId: 't1', content: 'SELECT', cursor: 6, selection: null, updatedAt: clock };
    store.drafts.save(draft);
    expect(store.drafts.get('t1')).toEqual(draft);
    store.drafts.delete('t1');
    expect(store.drafts.get('t1')).toBeNull();
  });

  it('validates settings and resets some or all keys', () => {
    expect(store.settings.set('editor.fontSize', 16)['editor.fontSize']).toBe(16);
    expect(() => store.settings.set('editor.fontSize', 99)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    store.settings.set('grid.nullText', '∅');
    expect(store.settings.reset(['editor.fontSize'])).toMatchObject({
      'editor.fontSize': 13,
      'grid.nullText': '∅',
    });
    expect(store.settings.reset()['grid.nullText']).toBe('NULL');
  });

  it('stores arbitrary JSON ui state and returns null for unknown keys', () => {
    expect(store.uiState.get('missing')).toBeNull();
    store.uiState.set('sidebar', { open: ['a', 'b'] });
    expect(store.uiState.get('sidebar')).toEqual({ open: ['a', 'b'] });
  });

  it('refuses calls after close', () => {
    store.close();
    expect(() => store.connections.list()).toThrow(/closed/);
  });
});
