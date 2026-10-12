import type { CellValue } from '@suite/contracts';

import { createEditStore, type EditColumn, type EditStore } from '../store';

// A small `people` table: id is the key (auto-increment), name is required, note optional, active has a default.

export const COLUMNS: EditColumn[] = [
  { key: 'id', name: 'id', kind: 'number', nullable: false, autoIncrement: true },
  { key: 'name', name: 'name', kind: 'text', nullable: false },
  { key: 'note', name: 'note', kind: 'text', nullable: true },
  { key: 'active', name: 'active', kind: 'boolean', nullable: false, hasDefault: true },
];

export const ROWS: CellValue[][] = [
  [1, 'Ada', null, true],
  [2, 'Grace', 'admiral', true],
  [3, 'Linus', null, false],
];

export function people(rows: CellValue[][] = ROWS, columns: EditColumn[] = COLUMNS): EditStore {
  return createEditStore({ columns: () => columns, rowCount: () => rows.length, row: (i) => rows[i] });
}
