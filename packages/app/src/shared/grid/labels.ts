import type { GridLabels } from '@suite/grid';

// The grid's own text (03 §11), localized by its owner: every key of GridLabels, read from `<prefix>.<key>` in the
// owner's catalog. A record over keyof GridLabels, so a label the grid adds fails the type check until it's listed.
const KEYS: Record<keyof GridLabels, true> = {
  filter: true,
  columnMenu: true,
  hideColumn: true,
  pinColumn: true,
  unpinColumn: true,
  columns: true,
  resize: true,
  primaryKey: true,
  foreignKey: true,
  followForeignKey: true,
  copy: true,
  copyWithHeaders: true,
  copyAs: true,
  copyCsv: true,
  copyCsvWithHeaders: true,
  copyJson: true,
  copyMarkdown: true,
  copySqlInsert: true,
  selectColumn: true,
  gridName: true,
  gridDescription: true,
  sortedBy: true,
  sortThen: true,
  sortRemoved: true,
  ascending: true,
  descending: true,
  editCell: true,
  setNull: true,
  setDefault: true,
  insertRow: true,
  save: true,
  cancel: true,
  editorName: true,
  required: true,
  invalidNumber: true,
  invalidInteger: true,
  invalidDecimal: true,
  invalidBoolean: true,
  invalidEnum: true,
  invalidDate: true,
  invalidTime: true,
  invalidTimestamp: true,
  invalidJson: true,
};

export const GRID_LABEL_KEYS = Object.keys(KEYS) as (keyof GridLabels)[];

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * Every grid label from `<prefix>.<key>`. The grid fills `{columns}` (sortedBy) and `{column}` (editorName) itself,
 * so they pass through; `gridName` is the owner's, already filled.
 */
export function gridLabels(t: Translate, prefix: string, gridName: string): GridLabels {
  const labels = {} as Record<keyof GridLabels, string>;
  for (const key of GRID_LABEL_KEYS) labels[key] = t(`${prefix}.${key}`);
  return {
    ...labels,
    sortedBy: t(`${prefix}.sortedBy`, { columns: '{columns}' }),
    editorName: t(`${prefix}.editorName`, { column: '{column}' }),
    gridName,
  };
}
