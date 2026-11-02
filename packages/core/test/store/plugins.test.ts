import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import type { PluginInstallRecord, PluginRegistryCacheRow } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// WP 5.2 plan §3.11: the install records (a driver version with none never runs) and the one cached registry list,
// whose sequence is the high-water mark (briefs/plugin-manager-plan.md change 2), in both stores.

const fromRegistry: PluginInstallRecord = {
  driverId: 'duckdb-ext',
  version: '1.2.0',
  manifestSha256: 'a'.repeat(64),
  archiveSha256: 'b'.repeat(64),
  source: 'registry',
  keyId: 'key-2026',
  publisher: { name: 'Ducks', github: 'ducks', url: 'https://github.com/ducks' },
  claims: {
    engines: [{ engine: 'duckdb-ext', displayName: 'DuckDB' }],
    urlSchemes: ['duckdb'],
    fileExtensions: ['db', 'duckdb'],
    features: ['explainPlan'],
  },
  installedAt: '2026-10-02T10:00:00.000Z',
};
const fromFile: PluginInstallRecord = {
  driverId: 'local-thing',
  version: '0.1.0',
  manifestSha256: 'c'.repeat(64),
  archiveSha256: 'd'.repeat(64),
  source: 'file',
  keyId: null,
  publisher: null,
  claims: {
    engines: [{ engine: 'local-thing', displayName: 'Local' }],
    urlSchemes: [],
    fileExtensions: [],
    features: [],
  },
  installedAt: '2026-10-02T11:00:00.000Z',
};
const cached: PluginRegistryCacheRow = {
  url: 'https://raw.githubusercontent.com/example/suite-driver-registry/main/registry.json',
  registryBytes: new Uint8Array([123, 34, 105, 34, 125, 0, 255]),
  keyId: 'key-2026',
  sequence: 7,
  fetchedAt: '2026-10-02T10:00:00.000Z',
};

describe.each(STORES)('%s store: plugin installs', (_name, make) => {
  const f = useStore(make);

  it('holds nothing until one is put', () => {
    expect(f.store.pluginInstalls.list()).toEqual([]);
    expect(f.store.pluginInstalls.get('duckdb-ext', '1.2.0')).toBeNull();
  });

  it('gives a record back as it was put, publisher and claims included, and a file with no publisher or key', () => {
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put(fromFile);
    expect(f.store.pluginInstalls.get('duckdb-ext', '1.2.0')).toEqual(fromRegistry);
    expect(f.store.pluginInstalls.get('local-thing', '0.1.0')).toEqual(fromFile);
    expect(f.store.pluginInstalls.get('duckdb-ext', '9.9.9')).toBeNull();
  });

  it('lists by driver id, then version', () => {
    const older = { ...fromRegistry, version: '1.1.0' };
    f.store.pluginInstalls.put(fromFile);
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put(older);
    expect(f.store.pluginInstalls.list()).toEqual([older, fromRegistry, fromFile]);
  });

  it('replaces the record for the same driver and version', () => {
    f.store.pluginInstalls.put(fromRegistry);
    const again = { ...fromRegistry, archiveSha256: 'e'.repeat(64), installedAt: '2026-10-03T10:00:00.000Z' };
    f.store.pluginInstalls.put(again);
    expect(f.store.pluginInstalls.list()).toEqual([again]);
  });

  it('deletes one version, and deleting one that is not there is a no-op', () => {
    const older = { ...fromRegistry, version: '1.1.0' };
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put(older);
    f.store.pluginInstalls.delete('duckdb-ext', '1.1.0');
    f.store.pluginInstalls.delete('duckdb-ext', '1.1.0');
    f.store.pluginInstalls.delete('other', '1.2.0');
    expect(f.store.pluginInstalls.list()).toEqual([fromRegistry]);
  });

  it("deletes every version of one driver and leaves the others'", () => {
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put({ ...fromRegistry, version: '1.1.0' });
    f.store.pluginInstalls.put(fromFile);
    f.store.pluginInstalls.deleteDriver('duckdb-ext');
    expect(f.store.pluginInstalls.list()).toEqual([fromFile]);
  });

  it('hands out copies, so changing one changes nothing stored', () => {
    f.store.pluginInstalls.put(fromRegistry);
    const got = f.store.pluginInstalls.get('duckdb-ext', '1.2.0')!;
    got.claims.urlSchemes.push('evil');
    got.publisher!.name = 'Someone else';
    expect(f.store.pluginInstalls.get('duckdb-ext', '1.2.0')).toEqual(fromRegistry);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.pluginInstalls.list()).toThrow(/closed/);
    expect(() => f.store.pluginInstalls.put(fromRegistry)).toThrow(/closed/);
  });
});

describe.each(STORES)('%s store: plugin registry cache', (_name, make) => {
  const f = useStore(make);

  it('is empty until a list is put', () => {
    expect(f.store.pluginRegistryCache.get()).toBeNull();
  });

  it('gives the row back as it was put, bytes and all', () => {
    f.store.pluginRegistryCache.put(cached);
    const got = f.store.pluginRegistryCache.get();
    expect(got).toEqual(cached);
    expect(got?.registryBytes).toBeInstanceOf(Uint8Array);
  });

  it('holds one row: the next put replaces it, whatever its url', () => {
    f.store.pluginRegistryCache.put(cached);
    const mirror = {
      ...cached,
      url: 'https://mirror.example/registry.json',
      registryBytes: new Uint8Array([1, 2, 3]),
      sequence: 8,
    };
    f.store.pluginRegistryCache.put(mirror);
    expect(f.store.pluginRegistryCache.get()).toEqual(mirror);
  });

  it('clears the row, high-water mark and all', () => {
    f.store.pluginRegistryCache.put(cached);
    f.store.pluginRegistryCache.clear();
    expect(f.store.pluginRegistryCache.get()).toBeNull();
    f.store.pluginRegistryCache.clear();
  });

  it('takes a sequence from 1 to 2^31 and refuses one outside it, keeping the row it had', () => {
    f.store.pluginRegistryCache.put({ ...cached, sequence: 1 });
    f.store.pluginRegistryCache.put({ ...cached, sequence: 2 ** 31 });
    expect(f.store.pluginRegistryCache.get()?.sequence).toBe(2 ** 31);
    expect(() => f.store.pluginRegistryCache.put({ ...cached, sequence: 0 })).toThrow();
    expect(() => f.store.pluginRegistryCache.put({ ...cached, sequence: 2 ** 31 + 1 })).toThrow();
    expect(f.store.pluginRegistryCache.get()?.sequence).toBe(2 ** 31);
  });

  it('hands out a copy of the bytes', () => {
    f.store.pluginRegistryCache.put(cached);
    f.store.pluginRegistryCache.get()!.registryBytes[0] = 0;
    expect(f.store.pluginRegistryCache.get()).toEqual(cached);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.pluginRegistryCache.get()).toThrow(/closed/);
    expect(() => f.store.pluginRegistryCache.put(cached)).toThrow(/closed/);
  });
});

describe('sqlite store: plugins on disk', () => {
  const file = (dir: string): string => path.join(dir, 'suite.db');
  const f = useStore((options, dir) => createSqliteStore(file(dir), options));

  /** Runs `sql` on the closed store's file, then reopens the store. */
  const tamper = (sql: string): void => {
    f.store.close();
    const db = new Database(file(f.dir));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    f.store = createSqliteStore(file(f.dir));
  };

  it('keeps install records and the cached list across reopening', () => {
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put(fromFile);
    f.store.pluginRegistryCache.put(cached);
    f.store.close();
    f.store = createSqliteStore(file(f.dir));
    expect(f.store.pluginInstalls.list()).toEqual([fromRegistry, fromFile]);
    expect(f.store.pluginRegistryCache.get()).toEqual(cached);
  });

  it("refuses a sequence outside 1 to 2^31 in SQLite's own CHECK", () => {
    tamper(`INSERT INTO plugin_registry_cache (id, url, registry_bytes, key_id, sequence, fetched_at)
            VALUES (1, 'u', x'00', 'k', 2147483648, 't')`);
    expect(f.store.pluginRegistryCache.get()?.sequence).toBe(2 ** 31);
    expect(() => tamper('UPDATE plugin_registry_cache SET sequence = 0')).toThrow(/CHECK/);
    expect(() => tamper('UPDATE plugin_registry_cache SET sequence = 2147483649')).toThrow(/CHECK/);
    expect(() => tamper('UPDATE plugin_registry_cache SET id = 2')).toThrow(/CHECK/);
  });

  it('skips a record whose publisher or claims no longer read as the contract says', () => {
    f.store.pluginInstalls.put(fromRegistry);
    f.store.pluginInstalls.put(fromFile);
    f.store.pluginInstalls.put({ ...fromRegistry, version: '1.3.0' });
    tamper(`UPDATE plugin_installs SET claims = '{"engines":[]}' WHERE driver_id = 'local-thing';
            UPDATE plugin_installs SET publisher = 'not json' WHERE version = '1.3.0'`);
    expect(f.store.pluginInstalls.list()).toEqual([fromRegistry]);
    expect(f.store.pluginInstalls.get('local-thing', '0.1.0')).toBeNull();
    expect(f.store.pluginInstalls.get('duckdb-ext', '1.3.0')).toBeNull();
  });
});
