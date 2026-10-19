import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import type { SavedPathGrant } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// ROB-121: the database files, keys and project folders the user chose, by kind and real path, in both stores. Only
// the core writes them; no RPC method does.

/** Paths a seed's list holds, as saved records hold them. */
const DB = { kind: 'database' as const, path: '~/db.sqlite' };
const KEY = { kind: 'key' as const, path: '/a/id' };
const PLANTED = { kind: 'database' as const, path: '/other/app.db' };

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

  // ROB-121, the security review of #115: the seed's list is fixed before the first call, so a path saved later never
  // joins it.
  it('snapshotSeed stores the list and takes the marker in one go; a second call stores nothing', () => {
    const grants = f.store.savedPathGrants;
    expect(grants.pendingSeed()).toEqual([]);
    expect(grants.snapshotSeed([DB, KEY, KEY])).toBe(true);
    expect(grants.pendingSeed()).toEqual([DB, KEY]);
    expect(grants.snapshotSeed([PLANTED])).toBe(false);
    expect(grants.snapshotSeed([])).toBe(false);
    expect(grants.pendingSeed()).toEqual([DB, KEY]);
  });

  it('an empty snapshot takes the marker too', () => {
    expect(f.store.savedPathGrants.snapshotSeed([])).toBe(true);
    expect(f.store.savedPathGrants.snapshotSeed([DB])).toBe(false);
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
  });

  it('a snapshot that fails partway stores nothing and keeps the marker', () => {
    const broken = {
      get kind(): never {
        throw new Error('bad entry');
      },
      path: '/b',
    };
    expect(() => f.store.savedPathGrants.snapshotSeed([DB, broken, KEY])).toThrow('bad entry');
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([]);
    expect(f.store.savedPathGrants.snapshotSeed([KEY])).toBe(true);
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([KEY]);
  });

  it('removePendingSeed removes one kind and path only, and removing one not there is a no-op', () => {
    const asProject = { kind: 'project' as const, path: KEY.path };
    f.store.savedPathGrants.snapshotSeed([DB, KEY, asProject]);
    f.store.savedPathGrants.removePendingSeed('key', KEY.path);
    f.store.savedPathGrants.removePendingSeed('key', KEY.path);
    f.store.savedPathGrants.removePendingSeed('database', '/elsewhere');
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([DB, asProject]);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.savedPathGrants.all()).toThrow(/closed/);
    expect(() => f.store.savedPathGrants.snapshotSeed([])).toThrow(/closed/);
    expect(() => f.store.savedPathGrants.pendingSeed()).toThrow(/closed/);
    expect(() => f.store.savedPathGrants.removePendingSeed('key', '/a')).toThrow(/closed/);
  });
});

describe('sqlite store: saved-path grants on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  const reopen = () => {
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
  };

  it('keeps the marker across reopening until the snapshot, and the list after it', () => {
    reopen();
    expect(f.store.savedPathGrants.snapshotSeed([DB, KEY])).toBe(true);
    f.store.savedPathGrants.removePendingSeed('database', DB.path);
    reopen();
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([KEY]);
    expect(f.store.savedPathGrants.snapshotSeed([PLANTED])).toBe(false);
    expect(f.store.savedPathGrants.pendingSeed()).toEqual([KEY]);
  });

  it('the marker is gone exactly when the list is stored', () => {
    const rows = (table: string) => {
      f.store.close();
      const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
      try {
        return db.prepare(`SELECT * FROM ${table}`).all();
      } finally {
        db.close();
        f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
      }
    };
    expect(rows('saved_path_seed')).toEqual([{ pending: 1 }]);
    expect(rows('saved_path_seed_pending')).toEqual([]);
    f.store.savedPathGrants.snapshotSeed([DB, KEY]);
    expect(rows('saved_path_seed')).toEqual([]);
    expect(rows('saved_path_seed_pending')).toEqual([DB, KEY]);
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
