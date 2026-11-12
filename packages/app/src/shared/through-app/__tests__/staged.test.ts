import { describe, expect, it } from 'vitest';

import { COLUMNS, people } from '#app/shared/edits/__tests__/fixtures';
import { fixPlan, rowKey, whereFor } from '../staged';

// Workflows #3 and #4: the row's key, and the staged change a model can apply, from the shared staged-edit store.

describe('rowKey', () => {
  it('is the key as the row was before any edit', () => {
    const store = people();
    expect(rowKey(store, 1, ['id'])).toEqual({ id: 2 });
    store.edit(1, 'id', 20);
    expect(rowKey(store, 1, ['id'])).toEqual({ id: 2 });
  });

  it('is null for a new row, a table without a key, or a key no literal carries', () => {
    const store = people();
    const added = store.insert({ name: 'New' });
    expect(rowKey(store, added, ['id'])).toBeNull();
    expect(rowKey(store, 0, [])).toBeNull();
    const binary = people([[{ $t: 'binary', size: 2, hex: '0001' }, 'Ada', null, true]]);
    expect(rowKey(binary, 0, ['id'])).toBeNull();
  });
});

describe('fixPlan', () => {
  it('is the rows’ keys and the one change they share', () => {
    const store = people();
    store.edit(0, 'note', 'checked');
    store.edit(2, 'note', 'checked');
    expect(fixPlan(store, ['id'])).toEqual({ keys: [{ id: 1 }, { id: 3 }], changes: { note: 'checked' } });
  });

  it('is blocked by new or deleted rows, rows changed differently, and DEFAULT', () => {
    const inserted = people();
    inserted.insert({ name: 'New' });
    expect(fixPlan(inserted, ['id'])).toEqual({ block: 'notUpdates' });

    const deleted = people();
    deleted.deleteRows([1]);
    expect(fixPlan(deleted, ['id'])).toEqual({ block: 'notUpdates' });

    const different = people();
    different.edit(0, 'note', 'a');
    different.edit(1, 'note', 'b');
    expect(fixPlan(different, ['id'])).toEqual({ block: 'differentChanges' });

    const defaulted = people();
    defaulted.setDefault([{ row: 0, column: 'active' }]);
    expect(fixPlan(defaulted, ['id'])).toEqual({ block: 'notValues' });
  });

  it('is blocked by JSON and time-zone timestamp values, which the model’s casts would change', () => {
    const columns = [
      ...COLUMNS,
      { key: 'meta', name: 'meta', kind: 'json' as const, nullable: true },
      { key: 'seen', name: 'seen', kind: 'timestamp' as const, typeName: 'timestamptz', nullable: true },
      { key: 'at', name: 'at', kind: 'timestamp' as const, typeName: 'timestamp', nullable: true },
    ];
    const rows = [[1, 'Ada', null, true, null, null, null]];
    const json = people(rows, columns);
    json.edit(0, 'meta', '{"a":1}');
    expect(fixPlan(json, ['id'])).toEqual({ block: 'notValues' });
    const zoned = people(rows, columns);
    zoned.edit(0, 'seen', '2026-11-12 10:00:00+01');
    expect(fixPlan(zoned, ['id'])).toEqual({ block: 'notValues' });
    const tagged = people(rows, columns);
    tagged.edit(0, 'note', { $t: 'timestamp', v: '2026-11-12 10:00:00.123456+01', tz: true });
    expect(fixPlan(tagged, ['id'])).toEqual({ block: 'notValues' });
    const plain = people(rows, columns);
    plain.edit(0, 'at', '2026-11-12 10:00:00');
    expect(fixPlan(plain, ['id'])).toMatchObject({ changes: { at: '2026-11-12 10:00:00' } });
  });

  it('is blocked by a key of more than one column: save() updates by the model’s one primary key', () => {
    const store = people();
    store.edit(0, 'note', 'checked');
    expect(fixPlan(store, ['id', 'name'])).toEqual({ block: 'compositeKey' });
  });

  it('is blocked by a column name Laravel reads as a JSON path or an alias', () => {
    for (const name of ['meta->role', 'a.b', 'x as y', 'x AS y']) {
      const columns = [...COLUMNS, { key: name, name, kind: 'text' as const, nullable: true }];
      const store = people([[1, 'Ada', null, true, null]], columns);
      store.edit(0, name, 'v');
      expect(fixPlan(store, ['id'])).toEqual({ block: 'columnName' });
    }
  });
});

describe('whereFor', () => {
  it('names one row by its key, several by IN, and a composite key by each column', () => {
    expect(whereFor([{ id: 1 }], 'mysql')).toEqual({ sql: '`id` = ?', bindings: [1] });
    expect(whereFor([{ id: 1 }, { id: 3 }], 'postgres')).toEqual({ sql: '"id" IN (?, ?)', bindings: [1, 3] });
    expect(
      whereFor(
        [
          { a: 1, b: 'x' },
          { a: 2, b: null },
        ],
        'postgres',
      ),
    ).toEqual({ sql: '(("a" = ? AND "b" = ?) OR ("a" = ? AND "b" IS NULL))', bindings: [1, 'x', 2] });
  });

  it('wraps an OR filter in parentheses, so a global scope applies to every row', () => {
    expect(whereFor([{ id: 1 }, { id: null }], 'mysql')).toEqual({
      sql: '(`id` = ? OR `id` IS NULL)',
      bindings: [1],
    });
  });

  it('quotes hostile column names, and binds tagged values as their text', () => {
    expect(whereFor([{ 'a`b': { $t: 'date', v: '2026-11-12' } }], 'mysql')).toEqual({
      sql: '`a``b` = ?',
      bindings: ['2026-11-12'],
    });
    expect(whereFor([{ id: { $t: 'bytes', base64: 'AA==' } }], 'mysql')).toBeNull();
  });

  it('writes big numeric keys unquoted, so MySQL doesn’t compare them as doubles', () => {
    expect(
      whereFor(
        [{ id: { $t: 'bigint', v: '76561198027302449' } }, { id: { $t: 'decimal', v: '-12.50' } }],
        'mysql',
      ),
    ).toEqual({ sql: '`id` IN (76561198027302449, -12.50)', bindings: [] });
    expect(whereFor([{ id: { $t: 'bigint', v: '1; DROP TABLE x' } }], 'mysql')).toEqual({
      sql: '`id` = ?',
      bindings: ['1; DROP TABLE x'],
    });
  });
});
