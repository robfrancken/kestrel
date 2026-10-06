import path from 'node:path';

import { defaultSettings } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '../../src/store/sqlite';
import { STORES, useStore } from './fixtures';

describe.each(STORES)('%s store: settings', (_name, make) => {
  const f = useStore(make);

  it('starts with every setting at its default', () => {
    expect(f.store.settings.get()).toEqual(defaultSettings());
  });

  it('sets a valid value and returns every setting', () => {
    expect(f.store.settings.set('editor.fontSize', 16)).toEqual({
      ...defaultSettings(),
      'editor.fontSize': 16,
    });
    f.store.settings.set('safety.defaultLevels', {
      ...defaultSettings()['safety.defaultLevels'],
      local: 'readOnly',
    });
    expect(f.store.settings.get()['editor.fontSize']).toBe(16);
    expect(f.store.settings.get()['safety.defaultLevels'].local).toBe('readOnly');
  });

  it('rejects a value outside the schema with INVALID_INPUT and changes nothing', () => {
    f.store.settings.set('grid.nullText', '∅');
    const before = f.store.settings.get();
    for (const [key, value] of [
      ['editor.fontSize', 99],
      ['editor.fontSize', '16'],
      ['appearance.theme', 'purple'],
      ['grid.nullText', null],
      ['safety.defaultLevels', { local: 'off' }],
    ] as const) {
      expect(() => f.store.settings.set(key, value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
    expect(f.store.settings.get()).toEqual(before);
  });

  it('copies values in and out', () => {
    const paths = { git: '/usr/bin/git' };
    f.store.settings.set('transfer.toolPaths', paths);
    paths.git = 'changed';
    const got = f.store.settings.get();
    got['transfer.toolPaths']['git'] = 'changed again';
    expect(f.store.settings.get()['transfer.toolPaths']).toEqual({ git: '/usr/bin/git' });
  });

  it('resets the given keys, or all of them', () => {
    f.store.settings.set('editor.fontSize', 16);
    f.store.settings.set('grid.nullText', '∅');
    expect(f.store.settings.reset(['editor.fontSize'])).toEqual({
      ...defaultSettings(),
      'grid.nullText': '∅',
    });
    expect(f.store.settings.reset()).toEqual(defaultSettings());
    expect(f.store.settings.get()).toEqual(defaultSettings());
  });
});

describe('sqlite store: settings on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps settings across reopening', () => {
    f.store.settings.set('editor.fontSize', 16);
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.settings.get()['editor.fontSize']).toBe(16);
  });

  it('fills defaults for keys added after a value was stored, and ignores stored values the schema no longer accepts', async () => {
    f.store.settings.set('editor.fontSize', 16);
    f.store.close();
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(path.join(f.dir, 'suite.db'));
    // As if an older version wrote these: one key it knew, one key since removed, one value since made invalid.
    db.prepare("DELETE FROM settings WHERE key <> 'editor.fontSize'").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('removed.key', '1'), ('grid.pageSize', '5')").run();
    db.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.settings.get()).toEqual({ ...defaultSettings(), 'editor.fontSize': 16 });
  });
});
