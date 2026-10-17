import type { CellValue, IndexDef, TableStructure } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import { bulkValues, createActiveRowBulk, createBulkLoader, stageOnRows, uniqueColumns } from '../bulk';
import { selectedRows } from '../selection';
import { createEditStore, type EditColumn } from '../store';
import { COLUMNS, people } from './fixtures';

// Bulk edit (database 1.x §4.1, §4.3, DATA-14): the mixed state of a column across the selected rows, staging one
// value on every row as one undo step, the unique-column check, and the ActiveRowBulk both grid owners publish.

const index = (columns: string[], extra: Partial<IndexDef> = {}): IndexDef => ({
  name: `${columns.join('_')}_idx`,
  columns: columns.map((name) => ({ name, expression: null, order: null })),
  unique: true,
  primary: false,
  method: null,
  where: null,
  ...extra,
});

const structure = (patch: Partial<Pick<TableStructure, 'primaryKey' | 'uniques' | 'indexes'>>) => ({
  primaryKey: null,
  uniques: [],
  indexes: [],
  ...patch,
});

/** `people` with `count` rows: row i is [i + 1, `P<i>`, null or 'x', true]. */
function many(count: number, columns: EditColumn[] = COLUMNS) {
  const rows: CellValue[][] = Array.from({ length: count }, (_, i) => [
    i + 1,
    `P${i}`,
    i % 2 ? 'x' : null,
    true,
  ]);
  return createEditStore({ columns: () => columns, rowCount: () => rows.length, row: (i) => rows[i] });
}

describe('bulkValues', () => {
  it('is the shared value of source rows, or mixed', () => {
    const store = people();
    expect(bulkValues(store, [0, 1], 'active')).toEqual({ same: true, value: true });
    expect(bulkValues(store, [0, 1, 2], 'active')).toEqual({ same: false });
    expect(bulkValues(store, [0, 2], 'note')).toEqual({ same: true, value: null });
  });

  it('tells NULL from a value', () => {
    expect(bulkValues(people(), [0, 1], 'note')).toEqual({ same: false });
  });

  it('applies staged values and includes inserted rows', () => {
    const store = people();
    store.edit(1, 'note', null);
    expect(bulkValues(store, [0, 1, 2], 'note')).toEqual({ same: true, value: null });
    const added = store.insert({ name: 'Ada' });
    expect(bulkValues(store, [0, added], 'name')).toEqual({ same: true, value: 'Ada' });
    expect(bulkValues(store, [1, added], 'name')).toEqual({ same: false });
  });

  it('tells a staged DEFAULT from NULL', () => {
    const store = people();
    store.setDefault([{ row: 1, column: 'note' }]);
    expect(bulkValues(store, [0, 1], 'note')).toEqual({ same: false });
    store.setDefault([{ row: 0, column: 'note' }]);
    expect(bulkValues(store, [0, 1], 'note')).toEqual({ same: true, value: null });
  });
});

describe('stageOnRows', () => {
  it('stages the value on every row as one undo step', () => {
    const store = many(12);
    const rows = Array.from({ length: 12 }, (_, i) => i);
    stageOnRows(store, rows, { note: 'set' });
    expect(store.pending.value).toBe(12);
    expect(bulkValues(store, rows, 'note')).toEqual({ same: true, value: 'set' });
    const changes = store.toRowChanges(['id']);
    expect(changes).toHaveLength(12);
    expect(changes.every((c) => c.op === 'update')).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.pending.value).toBe(0);
    expect(store.canUndo.value).toBe(false);
  });

  it('gives inserted rows the value in their INSERT', () => {
    const store = people();
    const added = store.insert({ name: 'New' });
    stageOnRows(store, [0, added], { note: 'both' });
    const changes = store.toRowChanges(['id']);
    expect(changes.map((c) => c.op)).toEqual(['update', 'insert']);
    expect(changes[1]).toMatchObject({ op: 'insert', values: { name: 'New', note: 'both' } });
  });
});

describe('uniqueColumns', () => {
  it('has the primary key, single-column uniques and single-column unique indexes', () => {
    const found = uniqueColumns(
      structure({
        primaryKey: ['id'],
        uniques: [
          { name: 'email_key', columns: ['email'] },
          { name: 'pair_key', columns: ['first', 'last'] },
        ],
        indexes: [
          index(['slug']),
          index(['tag'], { unique: false }),
          index(['a', 'b']),
          { ...index(['x']), columns: [{ name: null, expression: 'lower(x)', order: null }] },
        ],
      }),
    );
    expect([...found].sort()).toEqual(['email', 'id', 'slug']);
  });

  it('is empty without a structure', () => {
    expect(uniqueColumns(null).size).toBe(0);
  });
});

describe('createActiveRowBulk', () => {
  it('leaves rows marked for deletion out and counts them', () => {
    const store = many(5);
    store.deleteRows([1, 3]);
    const bulk = createActiveRowBulk({ store, selected: selectedRows([], null), structure: null });
    expect(bulk.rows).toEqual([]);
    const five = createActiveRowBulk({
      store,
      selected: { rows: [0, 1, 2, 3, 4], total: 5 },
      structure: null,
    });
    expect(five.rows).toEqual([0, 2, 4]);
    expect(five.skipped).toEqual({ deleted: 2, overLimit: 0 });
  });

  it('counts rows over the limit', () => {
    const store = many(12_000);
    const range = { rowStart: 0, rowEnd: 12_000, colStart: 0, colEnd: 4 };
    const bulk = createActiveRowBulk({ store, selected: selectedRows([range], null), structure: null });
    expect(bulk.rows).toHaveLength(10_000);
    expect(bulk.skipped).toEqual({ deleted: 0, overLimit: 2_000 });
  });

  it('stages setValues on its rows as one undo step, never in a blocked column', () => {
    const store = many(4);
    const bulk = createActiveRowBulk({
      store,
      selected: { rows: [0, 1, 2], total: 3 },
      structure: structure({ uniques: [{ name: 'name_key', columns: ['name'] }] }),
    });
    bulk.setValues({ name: 'same' });
    expect(store.pending.value).toBe(0);
    bulk.setValues({ note: 'n' });
    expect(store.pending.value).toBe(3);
    expect(bulkValues(store, [0, 1, 2], 'name')).toEqual({ same: false });
    expect(bulk.valueOf('note')).toEqual({ same: true, value: 'n' });
    store.undo();
    expect(store.pending.value).toBe(0);
  });

  it('stages nothing when the owner says it can no longer edit', () => {
    const store = many(3);
    const bulk = createActiveRowBulk({
      store,
      selected: { rows: [0, 1], total: 2 },
      structure: null,
      canEdit: () => false,
    });
    bulk.setValues({ note: 'n' });
    expect(store.pending.value).toBe(0);
  });

  it('blocks by table column name, so an aliased result column is still blocked', () => {
    const aliased: EditColumn[] = [
      { key: 'person', name: 'id', kind: 'number', nullable: false },
      { key: 'mail', name: 'email', kind: 'text', nullable: false },
      { key: 'label', name: 'name', kind: 'text', nullable: true },
    ];
    const store = createEditStore({ columns: () => aliased, rowCount: () => 2, row: () => [1, 'a', 'b'] });
    const bulk = createActiveRowBulk({
      store,
      selected: { rows: [0, 1], total: 2 },
      structure: structure({ primaryKey: ['id'], uniques: [{ name: 'email_key', columns: ['email'] }] }),
    });
    expect(bulk.blocked('person')).toBe('unique');
    expect(bulk.blocked('mail')).toBe('unique');
    expect(bulk.blocked('label')).toBeNull();
    expect(bulk.blocked('missing')).toBeNull();
  });

  it('remembers valueOf until something is staged', () => {
    const store = people();
    const bulk = createActiveRowBulk({ store, selected: { rows: [0, 1], total: 2 }, structure: null });
    const first = bulk.valueOf('note');
    expect(bulk.valueOf('note')).toBe(first);
    store.edit(1, 'note', null);
    expect(bulk.valueOf('note')).toEqual({ same: true, value: null });
  });
});

describe('createBulkLoader', () => {
  function source(count: number, loaded: Set<number>) {
    // The rows arrive later, as from the core.
    const ensureRange = vi.fn((start: number, end: number) =>
      Promise.resolve().then(() => {
        for (let row = start; row < end; row++) loaded.add(row);
      }),
    );
    return {
      rowCount: shallowRef(count),
      getRow: (row: number) => (loaded.has(row) ? [row + 1, `P${row}`, null, true] : undefined),
      ensureRange,
    };
  }

  it('is undefined for fewer than two rows or when the owner cannot edit', () => {
    const load = createBulkLoader();
    const store = many(5);
    const rowSource = source(5, new Set([0, 1, 2, 3, 4]));
    const input = { store, source: rowSource, structure: null, loaded: () => undefined };
    expect(load({ ...input, selected: { rows: [1], total: 1 }, canEdit: () => true })).toBeUndefined();
    expect(load({ ...input, selected: { rows: [1, 2], total: 2 }, canEdit: () => false })).toBeUndefined();
    expect(load({ ...input, selected: { rows: [1, 2], total: 2 }, canEdit: () => true })?.rows).toEqual([
      1, 2,
    ]);
  });

  it('fetches missing rows once per selection, then calls loaded', async () => {
    const load = createBulkLoader();
    const store = many(100);
    const rowSource = source(100, new Set([0]));
    const loaded = vi.fn();
    const input = {
      store,
      source: rowSource,
      structure: null,
      canEdit: () => true,
      loaded,
      selected: { rows: [0, 50, 60], total: 3 },
    };
    expect(load(input)).toBeUndefined();
    expect(load(input)).toBeUndefined();
    expect(rowSource.ensureRange.mock.calls).toEqual([
      [50, 51],
      [60, 61],
    ]);
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
    expect(load(input)?.rows).toEqual([0, 50, 60]);
  });

  it('counts inserted rows and rows the store already holds as loaded', () => {
    const load = createBulkLoader();
    const store = many(3);
    store.edit(2, 'note', 'kept');
    const added = store.insert();
    const rowSource = source(3, new Set([0]));
    const bulk = load({
      store,
      source: rowSource,
      structure: null,
      canEdit: () => true,
      loaded: () => undefined,
      selected: { rows: [0, 2, added], total: 3 },
    });
    expect(bulk?.rows).toEqual([0, 2, added]);
    expect(rowSource.ensureRange).not.toHaveBeenCalled();
  });
});

describe('review fixes', () => {
  it('reads each row once for every column, and nothing over the limit', () => {
    const store = many(4);
    const spy = vi.spyOn(store, 'rowValues');
    const bulk = createActiveRowBulk({ store, selected: { rows: [0, 1, 2, 3], total: 4 }, structure: null });
    for (const column of ['id', 'name', 'note', 'active']) bulk.valueOf(column);
    expect(spy).toHaveBeenCalledTimes(4);
    expect(bulk.valueOf('active')).toEqual({ same: true, value: true });
    spy.mockClear();
    const over = createActiveRowBulk({
      store,
      selected: { rows: [0, 1, 2, 3], total: 12_000 },
      structure: null,
    });
    expect(over.valueOf('active')).toEqual({ same: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses values that include a blocked column, so a key is never filled in part', () => {
    const store = many(3);
    const bulk = createActiveRowBulk({
      store,
      selected: { rows: [0, 1], total: 2 },
      structure: structure({ primaryKey: ['id'] }),
    });
    bulk.setValues({ id: 9, note: 'n' });
    expect(store.pending.value).toBe(0);
  });

  it("blocks the owner's key columns when the structure isn't known", () => {
    const bulk = createActiveRowBulk({
      store: many(3),
      selected: { rows: [0, 1], total: 2 },
      structure: null,
      keyColumns: ['id'],
    });
    expect(bulk.blocked('id')).toBe('unique');
    expect(bulk.blocked('note')).toBeNull();
  });
});

describe('createBulkLoader review fixes', () => {
  const loadedSource = (count: number) => ({
    rowCount: shallowRef(count),
    getRow: (row: number) => [row + 1, `P${row}`, null, true],
    ensureRange: vi.fn(() => Promise.resolve()),
  });

  it('gives back the same bulk while the rows and the staged state are unchanged', () => {
    const load = createBulkLoader();
    const store = many(5);
    const input = {
      store,
      source: loadedSource(5),
      structure: null,
      canEdit: () => true,
      loaded: () => undefined,
      selected: { rows: [0, 1, 2], total: 3 },
    };
    const first = load(input);
    expect(load({ ...input, selected: { rows: [0, 1, 2], total: 3 } })).toBe(first);
    store.edit(0, 'note', 'x');
    expect(load(input)).not.toBe(first);
    expect(load({ ...input, selected: { rows: [0, 1], total: 2 } })?.rows).toEqual([0, 1]);
  });

  it('fetches only the missing runs of rows, and nothing over the limit', () => {
    const load = createBulkLoader();
    const store = many(1_000_000);
    const loaded = new Set([6, 7]);
    const source = {
      rowCount: shallowRef(1_000_000),
      getRow: (row: number) => (loaded.has(row) ? [row + 1, `P${row}`, null, true] : undefined),
      ensureRange: vi.fn(() => new Promise<void>(() => undefined)),
    };
    const input = { store, source, structure: null, canEdit: () => true, loaded: () => undefined };
    expect(load({ ...input, selected: { rows: [5, 6, 7, 8, 9, 900_000], total: 6 } })).toBeUndefined();
    expect(source.ensureRange.mock.calls).toEqual([
      [5, 6],
      [8, 10],
      [900_000, 900_001],
    ]);
    source.ensureRange.mockClear();
    const over = load({ ...input, selected: { rows: [5, 900_000], total: 20_000 } });
    expect(over?.skipped.overLimit).toBe(19_998);
    expect(source.ensureRange).not.toHaveBeenCalled();
  });

  it("passes the owner's key columns on, so the key is blocked without a structure", () => {
    const load = createBulkLoader();
    const bulk = load({
      store: many(3),
      source: loadedSource(3),
      structure: null,
      keyColumns: ['id'],
      canEdit: () => true,
      loaded: () => undefined,
      selected: { rows: [0, 1], total: 2 },
    });
    expect(bulk?.blocked('id')).toBe('unique');
  });
});
