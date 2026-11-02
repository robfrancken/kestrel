import { describe, expect, it } from 'vitest';

import type { StoreChange } from '#core/store/types';
import { connection, STORES, useStore } from './fixtures';

// WP 5.20 plan §3.8: one change hook for the store. Every write of connections, groups, their secrets, saved queries,
// their folders and settings fires it once, whoever wrote (a window, an import, sync, a password remembered while
// connecting), so the core can tell every window and sync can export; touching lastUsedAt fires nothing.

describe.each(STORES)('%s store: the change hook', (_name, make) => {
  const f = useStore(make);
  const heard = (): StoreChange[] => {
    const changes: StoreChange[] = [];
    f.store.onChange((what) => changes.push(what));
    return changes;
  };

  it('save, delete and move of a connection, a group, a secret, a saved query and a folder fire once each', () => {
    const changes = heard();
    f.store.groups.save({ id: 'g1', name: 'Shop', parentId: null, order: 0, collapsed: false });
    f.store.groups.reorder([{ id: 'g1', parentId: null, order: 1 }]);
    f.store.connections.save(connection('c1'));
    f.store.connections.move([{ id: 'c1', groupId: 'g1', order: 0 }]);
    // A password remembered while connecting goes through the same write (review of #492).
    f.store.secrets.set('c1', 'dbPassword', { ciphertext: 'x', backend: 'keychain' });
    f.store.secrets.copy('c1', 'c1');
    f.store.secrets.set('c1', 'dbPassword', null);
    f.store.savedQueries.saveFolder({ id: 'f1', name: 'Reports', parentId: null, order: 0 });
    f.store.savedQueries.save({
      id: 'q1',
      name: 'Q',
      sql: 'SELECT 1',
      folderId: 'f1',
      connectionId: null,
      order: 0,
      createdAt: f.clock.now,
      updatedAt: f.clock.now,
    });
    f.store.savedQueries.move([{ id: 'q1', folderId: null, order: 1 }]);
    f.store.savedQueries.delete('q1');
    f.store.savedQueries.deleteFolder('f1');
    f.store.secrets.deleteAll('c1');
    f.store.connections.delete('c1');
    f.store.groups.delete('g1', null);
    expect(changes).toEqual([
      'groups',
      'groups',
      'connections',
      'connections',
      'secrets',
      'secrets',
      'secrets',
      'savedQueryFolders',
      'savedQueries',
      'savedQueries',
      'savedQueries',
      'savedQueryFolders',
      'secrets',
      'connections',
      'groups',
    ]);
  });

  it('settings.set and reset fire settings', () => {
    const changes = heard();
    f.store.settings.set('grid.fontSize', 14);
    f.store.settings.reset();
    expect(changes).toEqual(['settings', 'settings']);
  });

  it('connections.touch fires nothing, and neither do reads or a failed write', () => {
    f.store.connections.save(connection('c1'));
    const changes = heard();
    f.store.connections.touch('c1');
    f.store.connections.list();
    f.store.savedQueries.list();
    f.store.settings.get();
    expect(() => f.store.settings.set('grid.fontSize', 'big')).toThrow();
    expect(changes).toEqual([]);
  });

  it('a listener that unsubscribes hears nothing more, and one that throws stops no write', () => {
    const changes: StoreChange[] = [];
    const off = f.store.onChange((what) => changes.push(what));
    f.store.onChange(() => {
      throw new Error('listener');
    });
    f.store.connections.save(connection('c1'));
    off();
    f.store.connections.save(connection('c2'));
    expect(changes).toEqual(['connections']);
    expect(f.store.connections.list()).toHaveLength(2);
  });
});
