// Text the grid shows itself (03 §11): English defaults that the owning feature replaces with its localized
// strings through the `labels` prop.
export interface GridLabels {
  filter: string;
  columnMenu: string;
  hideColumn: string;
  columns: string;
  resize: string;
  primaryKey: string;
  foreignKey: string;
  /** The foreign-key arrow button and menu item. */
  followForeignKey: string;
  copy: string;
  copyWithHeaders: string;
  copyAs: string;
  copyCsv: string;
  copyJson: string;
  copyMarkdown: string;
  copySqlInsert: string;
  selectColumn: string;
  /** The grid's accessible name. */
  gridName: string;
  /** Sort announcements: `{columns}` is replaced by the sorted columns joined with `sortThen`. */
  sortedBy: string;
  sortThen: string;
  sortRemoved: string;
  ascending: string;
  descending: string;
}

export const DEFAULT_LABELS: GridLabels = {
  filter: 'Filter',
  columnMenu: 'Column menu',
  hideColumn: 'Hide column',
  columns: 'Columns',
  resize: 'Resize column',
  primaryKey: 'Primary key',
  foreignKey: 'Foreign key',
  followForeignKey: 'Open referenced row',
  copy: 'Copy',
  copyWithHeaders: 'Copy with headers',
  copyAs: 'Copy as',
  copyCsv: 'CSV',
  copyJson: 'JSON',
  copyMarkdown: 'Markdown',
  copySqlInsert: 'SQL INSERT',
  selectColumn: 'Select column',
  gridName: 'Data grid',
  sortedBy: 'Sorted by {columns}',
  sortThen: ', then ',
  sortRemoved: 'Sort removed',
  ascending: 'ascending',
  descending: 'descending',
};
