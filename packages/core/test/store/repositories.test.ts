import type { ConnectionConfig, WorkspaceState } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { STORES, connection, historyEntry, useStore } from './fixtures';

describe.each(STORES)('%s store', (_name, make) => {
  const f = useStore(make);

  describe('connections', () => {
    it('saves, gets and lists, never storing storedSecrets itself', () => {
      f.store.connections.save({ ...connection('c1'), storedSecrets: ['dbPassword'] } as ConnectionConfig);
      expect(f.store.connections.get('c1')).toEqual({ ...connection('c1'), storedSecrets: [] });
      expect(f.store.connections.get('nope')).toBeNull();
      expect(f.store.connections.list()).toHaveLength(1);
    });

    it('copies data in and out', () => {
      const input = connection('c1', { options: { a: '1' } });
      const saved = f.store.connections.save(input);
      saved.name = 'mutated';
      input.options['a'] = '2';
      expect(f.store.connections.get('c1')?.name).toBe('conn c1');
      expect(f.store.connections.get('c1')?.options).toEqual({ a: '1' });
    });

    it('replaces a connection saved again with the same id', () => {
      f.store.connections.save(connection('c1'));
      f.store.connections.save(connection('c1', { name: 'renamed', port: 6543 }));
      expect(f.store.connections.list().map((c) => [c.name, c.port])).toEqual([['renamed', 6543]]);
    });

    it('orders by order then name, and moves between groups', () => {
      f.store.connections.save(connection('b', { order: 2, name: 'Beta' }));
      f.store.connections.save(connection('a', { order: 1, name: 'Alpha' }));
      f.store.connections.save(connection('c', { order: 1, name: 'Aardvark' }));
      expect(f.store.connections.list().map((c) => c.id)).toEqual(['c', 'a', 'b']);
      f.store.connections.move([
        { id: 'b', groupId: 'g1', order: 0 },
        { id: 'missing', groupId: null, order: 0 },
      ]);
      expect(f.store.connections.list().map((c) => [c.id, c.groupId, c.order])).toEqual([
        ['b', 'g1', 0],
        ['c', null, 1],
        ['a', null, 1],
      ]);
    });

    it('touch sets lastUsedAt and nothing else', () => {
      f.store.connections.save(connection('a'));
      f.clock.now = '2026-10-02T11:00:00.000Z';
      f.store.connections.touch('a');
      f.store.connections.touch('missing');
      expect(f.store.connections.get('a')).toEqual({
        ...connection('a'),
        lastUsedAt: '2026-10-02T11:00:00.000Z',
        storedSecrets: [],
      });
    });

    it('deletes a connection with its secrets', () => {
      f.store.connections.save(connection('c1'));
      f.store.connections.save(connection('c2'));
      f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'b' });
      f.store.secrets.set('c2', 'dbPassword', { ciphertext: 'xyz', backend: 'b' });
      f.store.connections.delete('c1');
      expect(f.store.connections.get('c1')).toBeNull();
      expect(f.store.secrets.get('c1', 'dbPassword')).toBeNull();
      expect(f.store.secrets.keys('c1')).toEqual([]);
      expect(f.store.secrets.get('c2', 'dbPassword')).toEqual({ ciphertext: 'xyz', backend: 'b' });
      f.store.connections.delete('missing');
    });
  });

  describe('secrets', () => {
    it('sets, replaces and deletes ciphertext; storedSecrets is computed from keys', () => {
      f.store.connections.save(connection('c1'));
      f.store.secrets.set('c1', 'sshPassword:0', { ciphertext: 'def', backend: 'keychain' });
      f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'keychain' });
      f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc2', backend: 'keychain' });
      expect(f.store.secrets.get('c1', 'dbPassword')).toEqual({ ciphertext: 'abc2', backend: 'keychain' });
      expect(f.store.secrets.keys('c1')).toEqual(['dbPassword', 'sshPassword:0']);
      expect(f.store.connections.get('c1')?.storedSecrets).toEqual(['dbPassword', 'sshPassword:0']);
      expect(f.store.connections.list()[0]?.storedSecrets).toEqual(['dbPassword', 'sshPassword:0']);
      f.store.secrets.set('c1', 'sshPassword:0', null);
      f.store.secrets.set('c1', 'sshPassphrase:1', null);
      expect(f.store.secrets.keys('c1')).toEqual(['dbPassword']);
    });

    it('copies every secret to another connection, and deletes them all', () => {
      f.store.connections.save(connection('c1'));
      f.store.connections.save(connection('c2'));
      f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'b' });
      f.store.secrets.set('c1', 'sshPassphrase:1', { ciphertext: 'p', backend: 'b' });
      f.store.secrets.set('c2', 'dbPassword', { ciphertext: 'old', backend: 'b' });
      f.store.secrets.copy('c1', 'c2');
      expect(f.store.secrets.get('c2', 'dbPassword')).toEqual({ ciphertext: 'abc', backend: 'b' });
      expect(f.store.secrets.keys('c2')).toEqual(['dbPassword', 'sshPassphrase:1']);
      f.store.secrets.deleteAll('c1');
      expect(f.store.secrets.keys('c1')).toEqual([]);
      expect(f.store.secrets.keys('c2')).toHaveLength(2);
    });

    it('keeps secrets of a connection saved again', () => {
      f.store.connections.save(connection('c1'));
      f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'abc', backend: 'b' });
      f.store.connections.save(connection('c1', { name: 'renamed' }));
      expect(f.store.secrets.keys('c1')).toEqual(['dbPassword']);
    });
  });

  describe('groups', () => {
    const group = (id: string, extra: object = {}) => ({
      id,
      name: `group ${id}`,
      parentId: null,
      order: 0,
      collapsed: false,
      ...extra,
    });

    it('saves, replaces and lists in order', () => {
      f.store.groups.save(group('g2', { order: 1 }));
      f.store.groups.save(group('g1', { order: 0 }));
      f.store.groups.save(group('g1', { order: 0, collapsed: true }));
      expect(f.store.groups.list()).toEqual([group('g1', { collapsed: true }), group('g2', { order: 1 })]);
    });

    it('deletes a group, moving its child groups and connections', () => {
      f.store.groups.save(group('g1'));
      f.store.groups.save(group('g2', { parentId: 'g1' }));
      f.store.groups.save(group('g3'));
      f.store.connections.save(connection('c1', { groupId: 'g1' }));
      f.store.groups.delete('g1', 'g3');
      expect(f.store.groups.list().map((g) => [g.id, g.parentId])).toEqual([
        ['g2', 'g3'],
        ['g3', null],
      ]);
      expect(f.store.connections.get('c1')?.groupId).toBe('g3');
      f.store.groups.delete('g3', null);
      expect(f.store.groups.list().map((g) => [g.id, g.parentId])).toEqual([['g2', null]]);
      expect(f.store.connections.get('c1')?.groupId).toBeNull();
    });

    it('reorders and reparents', () => {
      f.store.groups.save(group('g1'));
      f.store.groups.save(group('g2', { order: 1 }));
      f.store.groups.reorder([
        { id: 'g2', parentId: null, order: 0 },
        { id: 'g1', parentId: 'g2', order: 5 },
        { id: 'missing', parentId: null, order: 0 },
      ]);
      expect(f.store.groups.list().map((g) => [g.id, g.parentId, g.order])).toEqual([
        ['g2', null, 0],
        ['g1', 'g2', 5],
      ]);
    });
  });

  describe('known hosts', () => {
    const key = { host: 'db.example.com', port: 22, keyType: 'ssh-ed25519', fingerprintSha256: 'SHA256:x' };

    it("adds entries with an id, a timestamp and source 'suite', finds them by host and port, and removes", () => {
      const added = f.store.knownHosts.add(key);
      expect(added).toEqual({ ...key, id: 'id-000001', addedAt: f.clock.now, source: 'suite' });
      f.store.knownHosts.add({ ...key, port: 2222, fingerprintSha256: 'SHA256:y' });
      expect(f.store.knownHosts.find('db.example.com', 22)).toEqual([added]);
      expect(f.store.knownHosts.find('db.example.com', 2222)).toHaveLength(1);
      expect(f.store.knownHosts.find('other', 22)).toEqual([]);
      expect(f.store.knownHosts.list()).toHaveLength(2);
      f.store.knownHosts.remove(added.id);
      f.store.knownHosts.remove('missing');
      expect(f.store.knownHosts.list().map((k) => k.port)).toEqual([2222]);
    });
  });

  describe('history', () => {
    const seed = (): void => {
      f.store.history.add(historyEntry('2026-10-01T00:00:00.000Z', { sql: 'SELECT * FROM users' }));
      f.store.history.add(
        historyEntry('2026-10-02T00:00:00.000Z', {
          sql: 'DELETE FROM users',
          status: 'error',
          errorMessage: 'boom',
          rowCount: null,
        }),
      );
      f.store.history.add(historyEntry('2026-10-02T05:00:00.000Z', { connectionId: 'c2', sql: 'select 2' }));
    };

    it('stores every field and searches newest first', () => {
      seed();
      const found = f.store.history.search({ limit: 10 });
      expect(found.map((e) => e.sql)).toEqual(['select 2', 'DELETE FROM users', 'SELECT * FROM users']);
      expect(found[1]).toEqual({
        ...historyEntry('2026-10-02T00:00:00.000Z', {
          sql: 'DELETE FROM users',
          status: 'error',
          errorMessage: 'boom',
          rowCount: null,
        }),
        id: 'id-000002',
      });
    });

    it('keeps the parameters a run used, and reads them back (WP 5.13)', () => {
      const params = {
        id: 7,
        big: { $t: 'bigint' as const, v: '9007199254740993' },
        nothing: null,
        password: '[redacted]',
      };
      f.store.history.add(
        historyEntry('2026-10-03T00:00:00.000Z', { sql: 'SELECT :id, :big, :nothing, :password', params }),
      );
      f.store.history.add(historyEntry('2026-10-03T00:00:01.000Z', { sql: 'SELECT 1' }));
      const [plain, bound] = f.store.history.search({ limit: 2 });
      expect(bound?.params).toEqual(params);
      expect(plain).not.toHaveProperty('params');
      // Values aren't searchable: only the SQL is.
      expect(f.store.history.search({ text: '9007199254740993', limit: 10 })).toEqual([]);
    });

    it('filters by text (case-insensitive substring), connection, status and the before cursor', () => {
      seed();
      expect(f.store.history.search({ text: 'USERS', limit: 10 }).map((e) => e.sql)).toEqual([
        'DELETE FROM users',
        'SELECT * FROM users',
      ]);
      expect(
        f.store.history.search({ text: 'from users', connectionId: 'c1', status: 'ok', limit: 10 }),
      ).toHaveLength(1);
      expect(f.store.history.search({ text: ' 2', limit: 10 }).map((e) => e.sql)).toEqual(['select 2']);
      expect(f.store.history.search({ text: 'nothing like this', limit: 10 })).toEqual([]);
      expect(f.store.history.search({ connectionId: 'c2', limit: 10 })).toHaveLength(1);
      expect(f.store.history.search({ status: 'error', limit: 10 })[0]?.sql).toBe('DELETE FROM users');
      expect(f.store.history.search({ before: '2026-10-02T00:00:00.000Z', limit: 10 })[0]?.sql).toBe(
        'SELECT * FROM users',
      );
    });

    it('pages with limit and the before cursor', () => {
      for (let day = 1; day <= 9; day++) f.store.history.add(historyEntry(`2026-09-0${day}T00:00:00.000Z`));
      const first = f.store.history.search({ text: 'select', limit: 4 });
      const second = f.store.history.search({ text: 'select', limit: 4, before: first.at(-1)?.executedAt });
      const third = f.store.history.search({ text: 'select', limit: 4, before: second.at(-1)?.executedAt });
      expect([...first, ...second, ...third].map((e) => e.executedAt.slice(8, 10))).toEqual([
        '09',
        '08',
        '07',
        '06',
        '05',
        '04',
        '03',
        '02',
        '01',
      ]);
    });

    it('treats search text literally, whatever FTS syntax it contains', () => {
      const sqls = [
        `SELECT "name" FROM t`,
        'SELECT a NEAR b',
        'SELECT count(*) FROM t',
        'SELECT 1 -- note',
        'SELECT x FROM t WHERE a = 1 AND b = 2 OR NOT c',
        "SELECT 'it''s' ^ col:val",
      ];
      sqls.forEach((sql, i) => f.store.history.add(historyEntry(`2026-10-01T00:00:0${i}.000Z`, { sql })));
      const find = (text: string): string[] => f.store.history.search({ text, limit: 10 }).map((e) => e.sql);
      expect(find('"name"')).toEqual([sqls[0]]);
      expect(find('"')).toEqual([sqls[0]]);
      expect(find('a NEAR b')).toEqual([sqls[1]]);
      expect(find('NEAR(')).toEqual([]);
      expect(find('count(*)')).toEqual([sqls[2]]);
      expect(find('*')).toEqual([sqls[2]]);
      expect(find('-- note')).toEqual([sqls[3]]);
      expect(find('-')).toEqual([sqls[3]]);
      expect(find('AND b = 2 OR NOT')).toEqual([sqls[4]]);
      expect(find("'it''s' ^ col:val")).toEqual([sqls[5]]);
      expect(find('^')).toEqual([sqls[5]]);
      expect(find(':')).toEqual([sqls[5]]);
      expect(find('')).toHaveLength(sqls.length);
    });

    it('deletes entries and clears one connection or everything', () => {
      seed();
      f.store.history.delete(['id-000001', 'missing']);
      expect(f.store.history.search({ limit: 10 })).toHaveLength(2);
      expect(f.store.history.search({ text: 'select *', limit: 10 })).toEqual([]);
      f.store.history.clear('c2');
      expect(f.store.history.search({ limit: 10 }).map((e) => e.connectionId)).toEqual(['c1']);
      expect(f.store.history.search({ text: 'select 2', limit: 10 })).toEqual([]);
      f.store.history.clear();
      expect(f.store.history.search({ limit: 10 })).toEqual([]);
    });

    it('prunes by age and by count, 0 meaning no limit, and returns how many it removed', () => {
      f.clock.now = '2026-10-10T00:00:00.000Z';
      for (let day = 1; day <= 9; day++) f.store.history.add(historyEntry(`2026-10-0${day}T00:00:00.000Z`));
      expect(f.store.history.prune({ maxEntries: 0, retentionDays: 0 })).toBe(0);
      expect(f.store.history.prune({ maxEntries: 0, retentionDays: 5 })).toBe(4); // keeps the 5th onwards
      expect(f.store.history.search({ limit: 10 }).at(-1)?.executedAt).toBe('2026-10-05T00:00:00.000Z');
      expect(f.store.history.prune({ maxEntries: 3, retentionDays: 0 })).toBe(2);
      expect(f.store.history.search({ limit: 10 }).map((e) => e.executedAt.slice(8, 10))).toEqual([
        '09',
        '08',
        '07',
      ]);
      expect(f.store.history.search({ text: 'select', limit: 10 })).toHaveLength(3);
      expect(f.store.history.prune({ maxEntries: 3, retentionDays: 30 })).toBe(0);
    });
  });

  describe('saved queries', () => {
    const query = (id: string, extra: object = {}) => ({
      id,
      name: `query ${id}`,
      sql: 'SELECT 1',
      folderId: null,
      connectionId: null,
      order: 0,
      createdAt: '2026-10-02T10:00:00.000Z',
      updatedAt: '2026-10-02T10:00:00.000Z',
      ...extra,
    });
    const folder = (id: string, extra: object = {}) => ({
      id,
      name: `folder ${id}`,
      parentId: null,
      order: 0,
      ...extra,
    });

    it('saves, replaces, lists in order and deletes queries and folders', () => {
      f.store.savedQueries.save(query('q2', { order: 1 }));
      f.store.savedQueries.save(query('q1', { connectionId: 'c1' }));
      f.store.savedQueries.save(query('q1', { connectionId: 'c1', sql: 'SELECT 2' }));
      f.store.savedQueries.saveFolder(folder('f1'));
      expect(f.store.savedQueries.list()).toEqual({
        queries: [query('q1', { connectionId: 'c1', sql: 'SELECT 2' }), query('q2', { order: 1 })],
        folders: [folder('f1')],
      });
      f.store.savedQueries.delete('q2');
      f.store.savedQueries.delete('missing');
      expect(f.store.savedQueries.list().queries.map((q) => q.id)).toEqual(['q1']);
    });

    it("deletes a folder, moving its queries and child folders to the folder's parent", () => {
      f.store.savedQueries.saveFolder(folder('top'));
      f.store.savedQueries.saveFolder(folder('f1', { parentId: 'top' }));
      f.store.savedQueries.saveFolder(folder('f2', { parentId: 'f1' }));
      f.store.savedQueries.save(query('q1', { folderId: 'f1' }));
      f.store.savedQueries.save(query('q2', { folderId: 'f2' }));
      f.store.savedQueries.deleteFolder('f1');
      f.store.savedQueries.deleteFolder('missing');
      const { queries, folders } = f.store.savedQueries.list();
      expect(folders.map((x) => [x.id, x.parentId])).toEqual([
        ['f2', 'top'],
        ['top', null],
      ]);
      expect(queries.map((q) => [q.id, q.folderId])).toEqual([
        ['q1', 'top'],
        ['q2', 'f2'],
      ]);
    });

    it('moves queries between folders', () => {
      f.store.savedQueries.save(query('q1'));
      f.store.savedQueries.save(query('q2', { order: 1 }));
      f.store.savedQueries.move([
        { id: 'q2', folderId: 'f1', order: 0 },
        { id: 'missing', folderId: null, order: 0 },
      ]);
      expect(f.store.savedQueries.list().queries.map((q) => [q.id, q.folderId, q.order])).toEqual([
        ['q1', null, 0],
        ['q2', 'f1', 0],
      ]);
    });
  });

  describe('workspace, drafts and UI state', () => {
    const layout = {
      sidebarWidth: 260,
      rightPanel: { open: false, width: 320, view: null },
      bottomPanel: { open: true, height: 200, view: 'consoleLog' },
    };
    const state = (windowId: string): WorkspaceState => ({
      windowId,
      activeApplet: 'database',
      database: {
        activeConnectionId: 'c1',
        connections: [
          {
            connectionId: 'c1',
            tabs: [
              { id: 't1', type: 'query', title: 'Q', connectionId: 'c1', pinned: false, payload: { n: [1] } },
            ],
            activeTabId: 't1',
            database: 'app',
            schema: 'public',
          },
        ],
        layout,
      },
      applets: { deploy: { layout, data: { written: 'by a newer version' } } },
      activeProject: null,
    });

    it('saves, loads, lists and deletes windows, keeping unknown applets', () => {
      expect(f.store.workspace.load('w1')).toBeNull();
      f.store.workspace.save(state('w2'));
      f.store.workspace.save(state('w1'));
      f.store.workspace.save({ ...state('w1'), activeApplet: 'deploy' });
      expect(f.store.workspace.load('w1')).toEqual({ ...state('w1'), activeApplet: 'deploy' });
      expect(f.store.workspace.listWindows()).toEqual(['w1', 'w2']);
      f.store.workspace.deleteWindow('w2');
      f.store.workspace.deleteWindow('missing');
      expect(f.store.workspace.listWindows()).toEqual(['w1']);
    });

    it('saves, gets and deletes drafts', () => {
      const draft = {
        tabId: 't1',
        content: 'SELECT 1',
        cursor: 3,
        selection: { from: 0, to: 6 },
        updatedAt: f.clock.now,
      };
      expect(f.store.drafts.get('t1')).toBeNull();
      f.store.drafts.save(draft);
      f.store.drafts.save({ ...draft, content: 'SELECT 2', selection: null });
      expect(f.store.drafts.get('t1')).toEqual({ ...draft, content: 'SELECT 2', selection: null });
      f.store.drafts.delete('t1');
      f.store.drafts.delete('missing');
      expect(f.store.drafts.get('t1')).toBeNull();
    });

    it('keeps UI state as JSON, null when unset', () => {
      expect(f.store.uiState.get('k')).toBeNull();
      f.store.uiState.set('k', { columns: [{ id: 'a', width: 120 }] });
      f.store.uiState.set('n', 5);
      expect(f.store.uiState.get('k')).toEqual({ columns: [{ id: 'a', width: 120 }] });
      expect(f.store.uiState.get('n')).toBe(5);
      f.store.uiState.set('n', 'text');
      expect(f.store.uiState.get('n')).toBe('text');
    });
  });
});
