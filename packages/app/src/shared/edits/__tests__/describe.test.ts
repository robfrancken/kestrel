import { describe, expect, it } from 'vitest';

import { describeChanges } from '../describe';
import { reviewLabels } from '../review';
import { toRowChangesWithOrigin } from '../to-row-changes';
import { COLUMNS, people } from './fixtures';
import type { EditStore } from '../store';

// The review dialog's changes in words (UI-4b, board NebReview): "status paid → shipped", keyed by the row's key.

const describeStore = (store: EditStore, keyColumns = ['id']) => {
  const entries = toRowChangesWithOrigin(store.snapshot(), COLUMNS, keyColumns);
  return describeChanges(
    {
      changes: entries.map((e) => e.change),
      origins: entries.map((e) => e.origin),
      snapshot: store.snapshot(),
    },
    COLUMNS,
  );
};

describe('describeChanges', () => {
  it('names each changed column with its value before and after, keyed by the row key', () => {
    const store = people();
    store.edit(1, 'note', 'rear admiral');
    store.edit(1, 'name', 'Grace H.');
    store.edit(2, 'note', 'kernel');
    expect(describeStore(store)).toEqual([
      {
        op: 'update',
        key: '2',
        cells: [
          { column: 'name', before: 'Grace', after: 'Grace H.' },
          { column: 'note', before: 'admiral', after: 'rear admiral' },
        ],
      },
      { op: 'update', key: '3', cells: [{ column: 'note', before: 'NULL', after: 'kernel' }] },
    ]);
  });

  it('lists deletes, then updates, then inserts, as the SQL runs; DEFAULT has no text', () => {
    const store = people();
    store.setDefault([{ row: 0, column: 'active' }]);
    store.insert({ name: 'Ken', note: null });
    store.deleteRows([2]);
    expect(describeStore(store)).toEqual([
      { op: 'delete', key: '3', cells: [] },
      { op: 'update', key: '1', cells: [{ column: 'active', before: 'true', after: null }] },
      {
        op: 'insert',
        key: '',
        cells: [
          { column: 'name', before: null, after: 'Ken' },
          { column: 'note', before: null, after: 'NULL' },
        ],
      },
    ]);
  });

  it('joins a key of several columns', () => {
    const store = people();
    store.edit(0, 'note', 'x');
    expect(describeStore(store, ['id', 'name'])[0]?.key).toBe('1, Ada');
  });

  it('cuts long values', () => {
    const store = people();
    store.edit(0, 'note', 'n'.repeat(500));
    const after = describeStore(store)[0]?.cells[0]?.after ?? '';
    expect(after.length).toBeLessThan(500);
    expect(after.endsWith('…')).toBe(true);
  });
});

describe('reviewLabels', () => {
  const t = (key: string, params: Record<string, unknown> = {}): string =>
    `${key}${Object.keys(params).length > 0 ? JSON.stringify(params) : ''}`;

  it("names the database and the environment, or only the database when there's no saved connection", () => {
    const target = { count: 2, table: 'orders', database: 'staging-shop' };
    const labels = reviewLabels(t, 'p', { ...target, environment: 'staging' });
    expect(labels.title).toBe('p.title{"count":"2","table":"orders"}');
    expect(labels.description).toBe(
      'p.description{"database":"staging-shop","environment":"shell.environment.staging"}',
    );
    expect(labels.commit).toBe('p.commit{"count":"2"}');
    expect(labels.showSql).toBe('p.showSql');
    expect(reviewLabels(t, 'p', { ...target, environment: null }).description).toBe(
      'p.descriptionNoEnvironment{"database":"staging-shop"}',
    );
  });
});
