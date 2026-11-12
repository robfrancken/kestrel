import { describe, expect, it } from 'vitest';

import { people } from '#app/shared/edits/__tests__/fixtures';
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
    ).toEqual({ sql: '("a" = ? AND "b" = ?) OR ("a" = ? AND "b" IS NULL)', bindings: [1, 'x', 2] });
  });

  it('quotes hostile column names, and binds tagged values as their text', () => {
    expect(whereFor([{ 'a`b': { $t: 'bigint', v: '9007199254740993' } }], 'mysql')).toEqual({
      sql: '`a``b` = ?',
      bindings: ['9007199254740993'],
    });
    expect(whereFor([{ id: { $t: 'bytes', base64: 'AA==' } }], 'mysql')).toBeNull();
  });
});
