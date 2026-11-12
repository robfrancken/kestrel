import type { CellValue, EditValue } from '@suite/contracts';

import { cellText } from '../foreign-keys';
import type { ReviewState } from './commit';
import { isDefault, type EditColumn } from './store';

// The review's changes in words (UI-4b, board NebReview): one line per row change, in the order the SQL runs, keyed
// by the row's key as it was ("10482"), each changed column with its value before and after ("status paid →
// shipped"). Values are plain text, cut like picker labels; the dialog draws them, never as HTML.

export interface ChangeCell {
  /** The database column name. */
  column: string;
  /** The value before, or null for a new row. */
  before: string | null;
  /** The value after, or null for DEFAULT, which the dialog names in its own words. */
  after: string | null;
}

export interface ChangeLine {
  op: 'update' | 'insert' | 'delete';
  /** The key's original values, joined; '' for a new row. */
  key: string;
  /** The changed columns, in column order; none for a delete. */
  cells: ChangeCell[];
}

const text = (value: CellValue): string => cellText(value).text;
const afterText = (value: EditValue): string | null => (isDefault(value) ? null : text(value));

export function describeChanges(
  review: Pick<ReviewState, 'changes' | 'origins' | 'snapshot'>,
  columns: readonly EditColumn[],
): ChangeLine[] {
  const indexOf = (name: string): number => columns.findIndex((column) => column.name === name);
  return review.changes.map((change, i): ChangeLine => {
    if (change.op === 'insert')
      return {
        op: 'insert',
        key: '',
        cells: Object.entries(change.values).map(([column, value]) => ({
          column,
          before: null,
          after: afterText(value),
        })),
      };
    const key = Object.values(change.key).map(text).join(', ');
    if (change.op === 'delete') return { op: 'delete', key, cells: [] };
    const row = review.origins[i]?.row;
    const original = row === null || row === undefined ? undefined : review.snapshot.originals.get(row);
    return {
      op: 'update',
      key,
      cells: Object.entries(change.set).map(([column, value]) => ({
        column,
        before: text(original?.[indexOf(column)] ?? null),
        after: afterText(value),
      })),
    };
  });
}
