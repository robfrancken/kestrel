import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import type { SavedPathGrant } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// ROB-121: the database files, keys and project folders the user chose, by kind and real path, in both stores. Only
// the core writes them; no RPC method does.

const grant = (over: Partial<SavedPathGrant> = {}): SavedPathGrant => ({
  kind: 'key',
  path: '/a/id',
  chosen: '/a/id',
  folderId: '1:2',
  chosenAt: '2026-10-02T10:00:00.000Z',
  ...over,
});

describe.each(STORES)('%s store: saved-path grants', (_name, make) => {
  const f = useStore(make);

  it('put then named returns it by kind and name', () => {
    f.store.savedPathGrants.put(grant());
    expect(f.store.savedPathGrants.named('key', 'id')).toEqual([grant()]);
    expect(f.store.savedPathGrants.named('database', 'id')).toHaveLength(0);
    expect(f.store.savedPathGrants.named('key', 'other')).toHaveLength(0);
    expect(f.store.savedPathGrants.all()).toEqual([grant()]);
  });

  it('put replaces the same kind and path', () => {
    f.store.savedPathGrants.put(grant());
    f.store.savedPathGrants.put(grant({ chosenAt: '2026-10-05T10:00:00.000Z', folderId: null }));
    expect(f.store.savedPathGrants.named('key', 'id')).toEqual([
      grant({ chosenAt: '2026-10-05T10:00:00.000Z', folderId: null }),
    ]);
    f.store.savedPathGrants.put(grant({ kind: 'project' }));
    expect(f.store.savedPathGrants.all()).toHaveLength(2);
  });

  it('removes one kind and path only', () => {
    f.store.savedPathGrants.put(grant());
    f.store.savedPathGrants.put(grant({ kind: 'project' }));
    f.store.savedPathGrants.remove('key', '/a/id');
    expect(f.store.savedPathGrants.all()).toEqual([grant({ kind: 'project' })]);
  });

  it('has the seed marker until it is cleared, and clearing it twice is a no-op', () => {
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(true);
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(true);
    f.store.savedPathGrants.clearSeedMarker();
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(false);
    f.store.savedPathGrants.clearSeedMarker();
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(false);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.savedPathGrants.all()).toThrow(/closed/);
    expect(() => f.store.savedPathGrants.hasSeedMarker()).toThrow(/closed/);
    expect(() => f.store.savedPathGrants.clearSeedMarker()).toThrow(/closed/);
  });
});

describe('sqlite store: saved-path grants on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('has the seed marker after the migration until it is cleared, also after reopening', () => {
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(true);
    f.store.savedPathGrants.clearSeedMarker();
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(false);
  });

  it('keeps an uncleared marker across reopening', () => {
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(true);
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.savedPathGrants.hasSeedMarker()).toBe(true);
  });

  it('keeps grants across reopening and stores the name for lookups', () => {
    f.store.savedPathGrants.put(grant());
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM saved_path_grants').all()).toEqual([
        {
          kind: 'key',
          path: '/a/id',
          name: 'id',
          chosen: '/a/id',
          folder_id: '1:2',
          chosen_at: '2026-10-02T10:00:00.000Z',
        },
      ]);
    } finally {
      db.close();
    }
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.savedPathGrants.named('key', 'id')).toEqual([grant()]);
  });
});
