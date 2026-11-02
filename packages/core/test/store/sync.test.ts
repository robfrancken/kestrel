import { describe, expect, it } from 'vitest';

import type { SyncConfigRecord, SyncItemRecord } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// WP 5.20 plan §3.8: sync's tables. The target, scopes, secrets mode and sealed passphrase live here, never in
// settings; each entity's base (briefs/sync-plan.md change 7: with the folder's modifiedAt we last agreed on); and the
// review list, at most 200 items.

const config: SyncConfigRecord = {
  kind: 'folder',
  path: '/Users/me/Dropbox/Sync',
  scopes: ['connections', 'settings'],
  secrets: 'encrypt',
  machineId: '0191f0a0-0000-7000-8000-00000000f5c1',
  machineLabel: 'Laptop',
  passphraseCiphertext: 'sealed',
  passphraseBackend: 'keychain',
  manifestPin: '{"version":1,"encryption":"abc"}',
  replacePending: null,
  lastSyncAt: null,
};

const item = (n: number): SyncItemRecord => ({
  id: `item-${String(n).padStart(3, '0')}`,
  type: n % 2 === 0 ? 'conflict' : 'held',
  kind: 'connection',
  entityId: `c${n}`,
  data: JSON.stringify({ n }),
  at: `2026-11-02T10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`,
});

describe.each(STORES)('%s store: sync', (_name, make) => {
  const f = useStore(make);

  it('config round trip', () => {
    expect(f.store.sync.config.get()).toBeNull();
    f.store.sync.config.set(config);
    expect(f.store.sync.config.get()).toEqual(config);
    f.store.sync.config.set({ ...config, secrets: 'exclude', passphraseCiphertext: null, lastSyncAt: 'now' });
    expect(f.store.sync.config.get()).toMatchObject({
      secrets: 'exclude',
      passphraseCiphertext: null,
      lastSyncAt: 'now',
    });
  });

  it('keeps each entity base, with the folder modifiedAt it agreed on', () => {
    const base = {
      kind: 'connection',
      id: 'c1',
      baseHash: 'h1',
      baseModifiedAt: '2026-11-02T10:00:00.000Z',
      baseOurs: true,
      localChangedAt: null,
      ignoredHash: null,
    } as const;
    f.store.sync.entities.set(base);
    f.store.sync.entities.set({ ...base, kind: 'group', id: 'g1', baseOurs: false });
    expect(f.store.sync.entities.get('connection', 'c1')).toEqual(base);
    expect(f.store.sync.entities.get('connection', 'nope')).toBeNull();
    f.store.sync.entities.set({ ...base, baseHash: 'h2' });
    expect(f.store.sync.entities.all().map((e) => `${e.kind}/${e.id}/${e.baseHash}`)).toEqual([
      'connection/c1/h2',
      'group/g1/h1',
    ]);
    f.store.sync.entities.delete('group', 'g1');
    expect(f.store.sync.entities.all()).toHaveLength(1);
  });

  it('items are capped at 200, oldest first', () => {
    for (let n = 0; n < 205; n++) f.store.sync.items.add(item(n));
    const items = f.store.sync.items.list();
    expect(items).toHaveLength(200);
    expect(items[0]?.id).toBe('item-005');
    expect(items.at(-1)?.id).toBe('item-204');
    f.store.sync.items.remove(['item-005', 'item-204', 'nope']);
    expect(f.store.sync.items.list()).toHaveLength(198);
  });

  it('clear removes every sync row', () => {
    f.store.sync.config.set(config);
    f.store.sync.entities.set({
      kind: 'setting',
      id: 'grid.fontSize',
      baseHash: 'h',
      baseModifiedAt: null,
      baseOurs: false,
      localChangedAt: null,
      ignoredHash: null,
    });
    f.store.sync.items.add(item(1));
    f.store.sync.clear();
    expect(f.store.sync.config.get()).toBeNull();
    expect(f.store.sync.entities.all()).toEqual([]);
    expect(f.store.sync.items.list()).toEqual([]);
  });
});
