import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { EditStore } from '../store';
import { COLUMNS, people } from './fixtures';

// Staged edits → RowChange[] (spec 02 §2.7): keys from the key columns' original values, deletes first, then
// updates, then inserts, each in row order.

describe('toRowChanges', () => {
  it('converts updates, inserts and deletes with key columns', () => {
    const store = people();
    store.edit(1, 'note', 'rear admiral');
    store.setDefault([{ row: 1, column: 'active' }]);
    store.insert({ name: 'Ken', note: null });
    store.deleteRows([2]);
    expect(store.toRowChanges(['id'])).toEqual([
      { op: 'delete', key: { id: 3 } },
      { op: 'update', key: { id: 2 }, set: { note: 'rear admiral', active: { $default: true } } },
      { op: 'insert', values: { name: 'Ken', note: null } },
    ]);
  });

  it('uses the original key in WHERE when a key column is edited', () => {
    const store = people();
    store.edit(0, 'id', 10);
    expect(store.toRowChanges(['id'])).toEqual([{ op: 'update', key: { id: 1 }, set: { id: 10 } }]);
  });

  it('uses every key column, by column name', () => {
    const store = people();
    store.edit(0, 'note', 'x');
    expect(store.toRowChanges(['id', 'name'])).toEqual([
      { op: 'update', key: { id: 1, name: 'Ada' }, set: { note: 'x' } },
    ]);
  });

  it('drops an inserted row that is deleted, and an update of a row that is deleted', () => {
    const store = people();
    store.edit(0, 'note', 'x');
    const added = store.insert({ name: 'gone' });
    store.deleteRows([0, added]);
    expect(store.toRowChanges(['id'])).toEqual([{ op: 'delete', key: { id: 1 } }]);
  });

  it('refuses to convert without key columns when existing rows changed', () => {
    const store = people();
    store.insert({ name: 'only inserts' });
    expect(store.toRowChanges([])).toEqual([{ op: 'insert', values: { name: 'only inserts' } }]);
    store.edit(0, 'note', 'x');
    expect(() => store.toRowChanges([])).toThrow(/key/);
  });

  it('converts random sequences deterministically', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const ops = randomOps(seed);
      const a = replay(ops);
      const b = replay(ops);
      expect(a.toRowChanges(['id'])).toEqual(b.toRowChanges(['id']));
      // Undoing everything and redoing it lands on the same changes.
      const before = JSON.stringify(a.toRowChanges(['id']));
      let undone = 0;
      while (a.undo()) undone++;
      expect(a.toRowChanges(['id'])).toEqual([]);
      // Redo only what was just undone: the sequence's own undos may have left later steps on the redo side.
      for (let i = 0; i < undone; i++) a.redo();
      expect(JSON.stringify(a.toRowChanges(['id']))).toBe(before);
      // Every change names a key from the original rows; inserts never carry the temporary row index.
      for (const change of a.toRowChanges(['id'])) {
        if (change.op !== 'insert') expect([1, 2, 3, 4, 5]).toContain(change.key['id']);
      }
    }
  });
});

type Op =
  | { t: 'edit'; row: number; column: string; value: CellValue }
  | { t: 'null'; row: number; column: string }
  | { t: 'insert' }
  | { t: 'duplicate'; row: number }
  | { t: 'delete'; row: number }
  | { t: 'undo' };

const BASE: CellValue[][] = [1, 2, 3, 4, 5].map((id) => [id, `n${id}`, null, true]);

/** mulberry32: a tiny seeded generator, so a failing seed reproduces. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomOps(seed: number): Op[] {
  const next = prng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const columns = COLUMNS.map((c) => c.key);
  const ops: Op[] = [];
  for (let i = 0; i < 25; i++) {
    const row = int(8);
    const column = columns[int(columns.length)] ?? 'note';
    switch (int(6)) {
      case 0:
        ops.push({ t: 'edit', row, column, value: column === 'id' ? 100 + int(5) : `v${int(3)}` });
        break;
      case 1:
        ops.push({ t: 'null', row, column });
        break;
      case 2:
        ops.push({ t: 'insert' });
        break;
      case 3:
        ops.push({ t: 'duplicate', row });
        break;
      case 4:
        ops.push({ t: 'delete', row });
        break;
      default:
        ops.push({ t: 'undo' });
    }
  }
  return ops;
}

function replay(ops: Op[]): EditStore {
  const store = people(BASE);
  for (const op of ops) {
    const total = BASE.length + store.state.value.inserted.length;
    const row = 'row' in op ? op.row % total : 0;
    if (op.t === 'edit') store.edit(row, op.column, op.value);
    else if (op.t === 'null') store.setNull([{ row, column: op.column }]);
    else if (op.t === 'insert') store.insert();
    else if (op.t === 'duplicate') store.duplicate([row]);
    else if (op.t === 'delete') store.deleteRows([row]);
    else store.undo();
  }
  return store;
}
