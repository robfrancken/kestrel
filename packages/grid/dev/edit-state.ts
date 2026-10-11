import type { CellValue, EditValue } from '@suite/contracts';
import { computed, shallowRef, type Ref } from 'vue';

import type { GridEditState } from '../src/types';

// The demo's edit-state playground (WP 1.9 item 12): stages the edits the grid emits in a local GridEditState, as
// the owning feature would (02 §9.4), so the overlay can be tried and the browser tests can check it. A new
// GridEditState object is made on every change; the grid re-renders from it.

interface Staged {
  values: ReadonlyMap<number, ReadonlyMap<string, CellValue>>;
  inserted: readonly number[];
  deleted: ReadonlySet<number>;
}

const EMPTY: Staged = { values: new Map(), inserted: [], deleted: new Set() };

/** DEFAULT isn't a CellValue: the demo shows it as text. */
const shownValue = (value: EditValue): CellValue =>
  value !== null && typeof value === 'object' && '$default' in value
    ? { $t: 'other', v: 'DEFAULT', typeName: 'default' }
    : value;

export function useDemoEditState(rowCount: Readonly<Ref<number>>) {
  const staged = shallowRef<Staged>(EMPTY);

  function stage(cells: { row: number; column: string; value: CellValue }[]): void {
    const values = new Map(staged.value.values);
    for (const { row, column, value } of cells) {
      const row_ = new Map(values.get(row));
      row_.set(column, value);
      values.set(row, row_);
    }
    staged.value = { ...staged.value, values };
  }

  const editState = computed<GridEditState>(() => {
    const { values, inserted, deleted } = staged.value;
    return {
      dirty: new Map([...values].map(([row, cells]) => [row, new Set(cells.keys())])),
      inserted,
      deleted,
      valueAt: (row, key) => values.get(row)?.get(key),
    };
  });

  const pending = computed(() => {
    let cells = 0;
    for (const row of staged.value.values.values()) cells += row.size;
    return cells + staged.value.inserted.length + staged.value.deleted.size;
  });

  return {
    editState,
    pending,
    edit: (event: { row: number; column: string; value: EditValue }) =>
      stage([{ row: event.row, column: event.column, value: shownValue(event.value) }]),
    setNull: (event: { cells: { row: number; column: string }[] }) =>
      stage(event.cells.map((cell) => ({ ...cell, value: null }))),
    insertRow: () => {
      const { inserted } = staged.value;
      staged.value = { ...staged.value, inserted: [...inserted, rowCount.value + inserted.length] };
    },
    deleteRows: (event: { rows: number[] }) => {
      const deleted = new Set(staged.value.deleted);
      for (const row of event.rows) {
        if (deleted.has(row)) deleted.delete(row);
        else deleted.add(row);
      }
      staged.value = { ...staged.value, deleted };
    },
    discard: () => (staged.value = EMPTY),
  };
}
