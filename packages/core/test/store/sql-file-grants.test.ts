import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { STORES, useStore } from './fixtures';

// ROB-89: the SQL files the user chose, by real path, in both stores. Only the core writes them (files/grants.ts).

const grant = (file: string, openedAt = '2026-10-02T10:00:00.000Z', folderId: string | null = '1:2') => ({
  path: file,
  folderId,
  openedAt,
});

describe.each(STORES)('%s store: SQL file grants', (_name, make) => {
  const f = useStore(make);

  it('finds grants by file name, in any folder', () => {
    f.store.sqlFileGrants.put(grant('/q/a.sql'));
    f.store.sqlFileGrants.put(grant('/other/a.sql', undefined, null));
    f.store.sqlFileGrants.put(grant('/q/b.sql'));
    expect(f.store.sqlFileGrants.named('a.sql')).toEqual([
      grant('/other/a.sql', undefined, null),
      grant('/q/a.sql'),
    ]);
    expect(f.store.sqlFileGrants.named('A.sql')).toEqual([]);
    expect(f.store.sqlFileGrants.named('c.sql')).toEqual([]);
  });

  it('replaces the grant for a path', () => {
    f.store.sqlFileGrants.put(grant('/q/a.sql'));
    f.store.sqlFileGrants.put(grant('/q/a.sql', '2026-10-05T10:00:00.000Z', '3:4'));
    expect(f.store.sqlFileGrants.named('a.sql')).toEqual([
      grant('/q/a.sql', '2026-10-05T10:00:00.000Z', '3:4'),
    ]);
  });

  it('prunes grants opened before a time, and keeps only the paths retained', () => {
    f.store.sqlFileGrants.put(grant('/q/old.sql', '2026-07-01T10:00:00.000Z'));
    f.store.sqlFileGrants.put(grant('/q/a.sql'));
    f.store.sqlFileGrants.put(grant('/q/b.sql'));
    expect(f.store.sqlFileGrants.prune('2026-09-01T00:00:00.000Z')).toBe(1);
    expect(f.store.sqlFileGrants.named('old.sql')).toEqual([]);
    f.store.sqlFileGrants.retain(['/q/b.sql', '/q/never.sql']);
    expect(f.store.sqlFileGrants.named('a.sql')).toEqual([]);
    expect(f.store.sqlFileGrants.named('b.sql')).toEqual([grant('/q/b.sql')]);
    f.store.sqlFileGrants.retain([]);
    expect(f.store.sqlFileGrants.named('b.sql')).toEqual([]);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.sqlFileGrants.named('a.sql')).toThrow(/closed/);
    expect(() => f.store.sqlFileGrants.put(grant('/q/a.sql'))).toThrow(/closed/);
  });
});

describe('sqlite store: SQL file grants on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps grants across reopening, and stores the path, name, folder and time only', () => {
    f.store.sqlFileGrants.put(grant('/q/a.sql'));
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM sql_file_grants').all()).toEqual([
        { path: '/q/a.sql', name: 'a.sql', folder_id: '1:2', opened_at: '2026-10-02T10:00:00.000Z' },
      ]);
    } finally {
      db.close();
    }
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.sqlFileGrants.named('a.sql')).toEqual([grant('/q/a.sql')]);
  });
});
