import type { CellValue, EditValue, RowChange } from '@suite/contracts';

import type { EditColumn, Staged } from './store';

// Staged edits → RowChange[] (spec 02 §2.7). Keys come from the key columns' values as they were before any edit,
// so editing a key column still finds its row. Order: deletes, then updates, then inserts, each in row order, so a
// row deleted and re-inserted with the same unique value doesn't collide. Deleted rows send no update; inserted
// rows that were deleted were already dropped from the snapshot.

/** Where a change came from: a source row, or an inserted row's temporary id. */
export type ChangeOrigin = { row: number; id: null } | { row: null; id: string };

export function toRowChanges(
  staged: Staged,
  columns: readonly EditColumn[],
  keyColumns: readonly string[],
): RowChange[] {
  return toRowChangesWithOrigin(staged, columns, keyColumns).map((entry) => entry.change);
}

/** Like toRowChanges, with each change's origin, to map commit results back to rows. */
export function toRowChangesWithOrigin(
  staged: Staged,
  columns: readonly EditColumn[],
  keyColumns: readonly string[],
): { change: RowChange; origin: ChangeOrigin }[] {
  const index = new Map(columns.map((column, i) => [column.key, i]));
  const nameOf = new Map(columns.map((column) => [column.key, column.name]));
  const keyIndexes = keyColumns.map((name) => {
    const i = columns.findIndex((column) => column.name === name);
    if (i < 0) throw new Error(`Key column "${name}" is not in the result`);
    return [name, i] as const;
  });

  const keyOf = (row: number): Record<string, CellValue> => {
    if (keyIndexes.length === 0) throw new Error('Changing existing rows needs key columns');
    const original = staged.originals.get(row);
    if (!original) throw new Error(`Row ${row} has no original values`);
    return Object.fromEntries(keyIndexes.map(([name, i]) => [name, original[i] ?? null]));
  };

  const byName = (cells: ReadonlyMap<string, EditValue>): Record<string, EditValue> => {
    const out: Record<string, EditValue> = {};
    // Column order, so the generated SQL is the same however the edits were made.
    for (const [key] of [...cells].sort(([a], [b]) => (index.get(a) ?? 0) - (index.get(b) ?? 0))) {
      const value = cells.get(key);
      if (value !== undefined) out[nameOf.get(key) ?? key] = value;
    }
    return out;
  };

  const changes: { change: RowChange; origin: ChangeOrigin }[] = [];
  for (const row of [...staged.deleted].sort((a, b) => a - b))
    changes.push({ change: { op: 'delete', key: keyOf(row) }, origin: { row, id: null } });
  for (const [row, cells] of [...staged.updates].sort(([a], [b]) => a - b)) {
    if (staged.deleted.has(row) || cells.size === 0) continue;
    changes.push({
      change: { op: 'update', key: keyOf(row), set: byName(cells) },
      origin: { row, id: null },
    });
  }
  for (const inserted of staged.inserted)
    changes.push({
      change: { op: 'insert', values: byName(inserted.values) },
      origin: { row: null, id: inserted.id },
    });
  return changes;
}
