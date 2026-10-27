import { describe, expect, it } from 'vitest';

import type { SnapshotRow } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Capture and snapshot design §11 (WP 13.19a): the snapshot records, in both stores alike. A record names its file (a
// SQLite copy or a dump) or its server database (a Postgres template), and a pending template record (no size yet)
// is how the sweep finds a copy a crash left on the server.

const row = (id: string, patch: Partial<SnapshotRow> = {}): SnapshotRow => ({
  id,
  kind: 'restorable',
  engine: 'postgres',
  connectionId: 'c1',
  database: 'shop',
  method: 'template',
  file: null,
  serverName: 'shop__snap_0123456789ab',
  label: null,
  origin: 'user',
  siteId: null,
  bytes: 1024,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...patch,
});

describe.each(STORES)('snapshots (%s)', (_name, make) => {
  const fixture = useStore(make);

  it('keeps a record as written, replaces it by id, and removes it', () => {
    const { store } = fixture;
    expect(store.snapshots.list()).toEqual([]);
    store.snapshots.put(row('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f'));
    store.snapshots.put(
      row('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70', {
        engine: 'sqlite',
        method: 'file',
        file: '/data/snapshots/x.sqlite',
        serverName: null,
        label: 'Before',
        origin: 'seeded',
        siteId: 's1',
        bytes: null,
      }),
    );
    expect(store.snapshots.get('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70')).toEqual(
      row('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70', {
        engine: 'sqlite',
        method: 'file',
        file: '/data/snapshots/x.sqlite',
        serverName: null,
        label: 'Before',
        origin: 'seeded',
        siteId: 's1',
        bytes: null,
      }),
    );
    store.snapshots.put(row('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f', { bytes: 2048 }));
    expect(store.snapshots.list().map((r) => [r.id, r.bytes])).toEqual([
      ['0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f', 2048],
      ['0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70', null],
    ]);
    store.snapshots.remove('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f');
    expect(store.snapshots.get('0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f')).toBeNull();
    expect(store.snapshots.list()).toHaveLength(1);
  });
});
