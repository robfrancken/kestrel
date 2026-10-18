import { describe, expect, it } from 'vitest';

import { editStoreFor, disposeEditStore } from '../index';
import { parseCellText } from '../paste';
import { COLUMNS, people, ROWS } from './fixtures';

// The staged-edit store (WP 2.2 item 6): every staged operation, the GridEditState view, undo and redo, paste and
// validation warnings.

describe('staging', () => {
  it('edits a cell and shows it as dirty with its staged value', () => {
    const store = people();
    store.edit(1, 'name', 'Grace Hopper');
    const state = store.state.value;
    expect([...(state.dirty.get(1) ?? [])]).toEqual(['name']);
    expect(state.valueAt(1, 'name')).toBe('Grace Hopper');
    expect(state.valueAt(0, 'name')).toBeUndefined();
    expect(store.pending.value).toBe(1);
  });

  it('drops an edit that restores the original value', () => {
    const store = people();
    store.edit(1, 'name', 'X');
    store.edit(1, 'name', 'Grace');
    expect(store.state.value.dirty.size).toBe(0);
    expect(store.pending.value).toBe(0);
  });

  it('passes a new GridEditState object on every change', () => {
    const store = people();
    const before = store.state.value;
    store.edit(0, 'note', 'first');
    expect(store.state.value).not.toBe(before);
  });

  it('sets NULL and DEFAULT on several cells as one change', () => {
    const store = people();
    store.setNull([
      { row: 0, column: 'note' },
      { row: 1, column: 'note' },
    ]);
    store.setDefault([{ row: 2, column: 'active' }]);
    const state = store.state.value;
    expect(state.valueAt(1, 'note')).toBeNull();
    expect(state.valueAt(0, 'note')).toBeUndefined(); // already NULL: nothing to stage
    expect(state.dirty.get(2)?.has('active')).toBe(true);
    expect(store.staged(2, 'active')).toEqual({ $default: true });
    store.undo();
    expect(store.staged(2, 'active')).toBeUndefined();
    expect(store.state.value.valueAt(1, 'note')).toBeNull();
  });

  it('inserts rows after rowCount with temporary ids', () => {
    const store = people();
    const first = store.insert();
    const second = store.insert({ name: 'Margaret' });
    expect([first, second]).toEqual([3, 4]);
    const state = store.state.value;
    expect(state.inserted).toEqual([3, 4]);
    expect(state.valueAt(4, 'name')).toBe('Margaret');
    expect(state.valueAt(3, 'name')).toBeUndefined();
    expect(store.insertedIds()).toEqual(['new-1', 'new-2']);
    store.edit(3, 'name', 'Barbara');
    expect(store.state.value.valueAt(3, 'name')).toBe('Barbara');
  });

  it('duplicates rows as inserts without their auto-increment key', () => {
    const store = people();
    store.edit(1, 'note', 'rear admiral');
    const [copy] = store.duplicate([1]);
    expect(copy).toBe(3);
    const state = store.state.value;
    expect(state.valueAt(3, 'id')).toBeUndefined();
    expect(state.valueAt(3, 'name')).toBe('Grace');
    expect(state.valueAt(3, 'note')).toBe('rear admiral');
  });

  it('deletes existing rows and cancels inserted ones', () => {
    const store = people();
    store.insert({ name: 'A' });
    store.insert({ name: 'B' });
    store.deleteRows([0, 3]);
    const state = store.state.value;
    expect([...state.deleted]).toEqual([0]);
    expect(state.inserted).toEqual([3]);
    expect(state.valueAt(3, 'name')).toBe('B');
    expect(store.pending.value).toBe(2);
  });

  it('ignores edits of deleted rows and of non-editable columns', () => {
    const store = people(ROWS, [
      ...COLUMNS.slice(0, 3),
      { key: 'active', name: 'active', kind: 'boolean', nullable: false, editable: false },
    ]);
    store.deleteRows([0]);
    store.edit(0, 'name', 'gone');
    store.edit(1, 'active', false);
    expect(store.state.value.dirty.size).toBe(0);
  });

  it('merges staged values over the row for the row detail panel', () => {
    const store = people();
    store.edit(0, 'note', 'mathematician');
    expect(store.rowValues(0)).toEqual([1, 'Ada', 'mathematician', true]);
    const added = store.insert({ name: 'New' });
    expect(store.rowValues(added)).toEqual([null, 'New', null, null]);
  });

  it('shows a staged NULL over a value', () => {
    const store = people();
    store.setNull([{ row: 1, column: 'note' }]);
    expect(store.rowValues(1)).toEqual([2, 'Grace', null, true]);
  });

  it('discards everything', () => {
    const store = people();
    store.edit(0, 'note', 'x');
    store.insert();
    store.deleteRows([2]);
    store.discard();
    expect(store.hasChanges()).toBe(false);
    expect(store.state.value.inserted).toEqual([]);
    expect(store.canUndo.value).toBe(false);
  });
});

describe('undo and redo', () => {
  it('walks back and forth through every kind of change', () => {
    const store = people();
    store.edit(0, 'name', 'Ada L.');
    store.setNull([{ row: 1, column: 'note' }]);
    store.insert({ name: 'New' });
    store.duplicate([2]);
    store.deleteRows([2]);
    store.setDefault([{ row: 0, column: 'active' }]);
    const steps = [];
    while (store.canUndo.value) {
      steps.push(store.pending.value);
      store.undo();
    }
    expect(steps).toEqual([5, 5, 4, 3, 2, 1]);
    expect(store.hasChanges()).toBe(false);
    while (store.canRedo.value) store.redo();
    expect(store.pending.value).toBe(5);
    expect(store.staged(0, 'active')).toEqual({ $default: true });
    expect([...store.state.value.deleted]).toEqual([2]);
  });

  it('forgets the redo stack after a new change', () => {
    const store = people();
    store.edit(0, 'note', 'a');
    store.undo();
    store.edit(0, 'note', 'b');
    expect(store.canRedo.value).toBe(false);
    expect(store.redo()).toBe(false);
  });
});

describe('paste', () => {
  it('updates rows from the anchor and turns overflow into inserts', () => {
    const store = people();
    const result = store.paste(
      { row: 1, column: 'name' },
      [
        ['Grace H', 'x'],
        ['Linus T', ''],
        ['Ken', 'unix'],
      ],
      ['id', 'name', 'note', 'active'],
    );
    expect(result.errors).toEqual([]);
    const state = store.state.value;
    expect(state.valueAt(1, 'name')).toBe('Grace H');
    expect(state.valueAt(2, 'note')).toBe(''); // '' into a text cell is the empty string, not NULL
    expect(store.staged(2, 'note')).toBe('');
    expect(state.inserted).toEqual([3]);
    expect(state.valueAt(3, 'name')).toBe('Ken');
    expect(state.valueAt(3, 'note')).toBe('unix');
    store.undo();
    expect(store.hasChanges()).toBe(false);
  });

  it('follows the display order, skips columns past the end and reports values it cannot use', () => {
    const store = people();
    const result = store.paste({ row: 0, column: 'active' }, [['maybe', 'extra']], ['note', 'active']);
    expect(result.errors).toEqual([{ row: 0, column: 'active', message: 'invalidBoolean' }]);
    expect(store.hasChanges()).toBe(false);
  });

  it('parses text by column kind without losing precision', () => {
    const col = (kind: (typeof COLUMNS)[number]['kind'], extra = {}) => ({
      key: 'c',
      name: 'c',
      kind,
      nullable: true,
      ...extra,
    });
    expect(parseCellText('42', col('number'))).toEqual({ value: 42 });
    expect(parseCellText('9007199254740993', col('number'))).toEqual({
      value: { $t: 'bigint', v: '9007199254740993' },
    });
    expect(parseCellText('1.50', col('decimal'))).toEqual({ value: { $t: 'decimal', v: '1.50' } });
    expect(parseCellText('t', col('boolean'))).toEqual({ value: true });
    expect(parseCellText('', col('number'))).toEqual({ value: null });
    expect(parseCellText('', col('number', { nullable: false }))).toEqual({ error: 'required' });
    expect(parseCellText('{"a":1}', col('json'))).toEqual({ value: { $t: 'json', v: '{"a":1}' } });
    expect(parseCellText('{a', col('json'))).toEqual({ error: 'invalidJson' });
    expect(parseCellText('2026-10-12', col('date'))).toEqual({ value: { $t: 'date', v: '2026-10-12' } });
    expect(parseCellText('2026-10-12 10:00:00+02', col('timestamp', { typeName: 'timestamptz' }))).toEqual({
      value: { $t: 'timestamp', v: '2026-10-12 10:00:00+02', tz: true },
    });
    expect(parseCellText('red', col('enum', { enumValues: ['red', 'green'] }))).toEqual({ value: 'red' });
    expect(parseCellText('blue', col('enum', { enumValues: ['red', 'green'] }))).toEqual({
      error: 'invalidEnum',
    });
    expect(parseCellText('abc', col('binary'))).toEqual({ error: 'unsupported' });
  });
});

describe('validation warnings', () => {
  it('warns about required columns without a default on inserted rows, and NULL in NOT NULL columns', () => {
    const store = people();
    store.insert();
    store.insert({ name: 'ok' });
    store.edit(0, 'name', null);
    expect(store.warnings()).toEqual([
      { row: 0, column: 'name', code: 'notNull' },
      { row: 3, column: 'name', code: 'notNullWithoutDefault' },
    ]);
  });
});

describe('stores keyed by tab', () => {
  it('returns the same store for a tab until it is disposed', () => {
    const options = { columns: () => COLUMNS, rowCount: () => ROWS.length, row: (i: number) => ROWS[i] };
    const a = editStoreFor('tab-1', options);
    expect(editStoreFor('tab-1', options)).toBe(a);
    disposeEditStore('tab-1');
    expect(editStoreFor('tab-1', options)).not.toBe(a);
    disposeEditStore('tab-1');
  });
});
