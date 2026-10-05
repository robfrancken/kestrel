import type { ConnectionConfig } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { STORES, connection, useStore } from './fixtures';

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
});
