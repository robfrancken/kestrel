import type { CellValue, EditValue, RowChange } from '@suite/contracts';

import type { EditColumn, Staged } from './store';

// Staged edits → RowChange[] (spec 02 §2.7). Keys come from the key columns' values as they were before any edit,
// so editing a key column still finds its row. Order: deletes, then updates, then inserts, each in row order, so a
// row deleted and re-inserted with the same unique value doesn't collide. Deleted rows send no update; inserted
// rows that were deleted were already dropped from the snapshot.

export function toRowChanges(
  staged: Staged,
  columns: readonly EditColumn[],
  keyColumns: readonly string[],
): RowChange[] {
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

  const changes: RowChange[] = [];
  for (const row of [...staged.deleted].sort((a, b) => a - b))
    changes.push({ op: 'delete', key: keyOf(row) });
  for (const [row, cells] of [...staged.updates].sort(([a], [b]) => a - b)) {
    if (staged.deleted.has(row) || cells.size === 0) continue;
    changes.push({ op: 'update', key: keyOf(row), set: byName(cells) });
  }
  for (const inserted of staged.inserted) changes.push({ op: 'insert', values: byName(inserted.values) });
  return changes;
}
