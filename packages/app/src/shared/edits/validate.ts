import type { EditColumn, Staged } from './store';

// Validation warnings (WP 2.2 item 6). They don't block a commit (the database has the last word) but the review
// shows them: a NOT NULL column set to NULL, and an inserted row that leaves out a NOT NULL column with no default.

export interface EditWarning {
  row: number;
  column: string;
  code: 'notNull' | 'notNullWithoutDefault';
}

export function validateStaged(
  staged: Staged,
  columns: readonly EditColumn[],
  rowCount: number,
): EditWarning[] {
  const warnings: EditWarning[] = [];
  const required = columns.filter((c) => c.nullable === false && c.editable !== false);
  for (const [row, cells] of [...staged.updates].sort(([a], [b]) => a - b)) {
    if (staged.deleted.has(row)) continue;
    for (const column of required)
      if (cells.has(column.key) && cells.get(column.key) === null)
        warnings.push({ row, column: column.key, code: 'notNull' });
  }
  staged.inserted.forEach((inserted, i) => {
    for (const column of required) {
      const value = inserted.values.get(column.key);
      if (value === null) warnings.push({ row: rowCount + i, column: column.key, code: 'notNull' });
      else if (value === undefined && !column.hasDefault && !column.autoIncrement)
        warnings.push({ row: rowCount + i, column: column.key, code: 'notNullWithoutDefault' });
    }
  });
  return warnings;
}
