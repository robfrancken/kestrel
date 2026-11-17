// Text the grid shows itself (03 §11): English defaults that the owning feature replaces with its localized
// strings through the `labels` prop.
export interface GridLabels {
  filter: string;
  columnMenu: string;
  hideColumn: string;
  /** The column menu's pin item (DATA-5): pin a column into the frozen pane, or take it out. */
  pinColumn: string;
  unpinColumn: string;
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
  copyCsvWithHeaders: string;
  copyJson: string;
  copyMarkdown: string;
  copySqlInsert: string;
  selectColumn: string;
  /** The grid's accessible name. */
  gridName: string;
  /** Its description: Tab moves between cells, and Escape lets Tab reach the column headers. */
  gridDescription: string;
  /** Sort announcements: `{columns}` is replaced by the sorted columns joined with `sortThen`. */
  sortedBy: string;
  sortThen: string;
  sortRemoved: string;
  ascending: string;
  descending: string;
  /** Editing (WP 1.9 item 6): menu items, the popover editor and inline validation errors. */
  editCell: string;
  setNull: string;
  setDefault: string;
  insertRow: string;
  save: string;
  cancel: string;
  /** The in-cell editor's accessible name: `{column}` is replaced by the column name. */
  editorName: string;
  required: string;
  invalidNumber: string;
  invalidInteger: string;
  invalidDecimal: string;
  invalidBoolean: string;
  invalidEnum: string;
  invalidDate: string;
  invalidTime: string;
  invalidTimestamp: string;
  invalidJson: string;
}

export const DEFAULT_LABELS: GridLabels = {
  filter: 'Filter',
  columnMenu: 'Column menu',
  hideColumn: 'Hide column',
  pinColumn: 'Pin column',
  unpinColumn: 'Unpin column',
  columns: 'Columns',
  resize: 'Resize column',
  primaryKey: 'Primary key',
  foreignKey: 'Foreign key',
  followForeignKey: 'Open referenced row',
  copy: 'Copy',
  copyWithHeaders: 'Copy with headers',
  copyAs: 'Copy as',
  copyCsv: 'CSV',
  copyCsvWithHeaders: 'CSV with headers',
  copyJson: 'JSON',
  copyMarkdown: 'Markdown',
  copySqlInsert: 'SQL INSERT',
  selectColumn: 'Select column',
  gridName: 'Data grid',
  gridDescription: 'Tab moves between cells. Press Escape, then Tab, to reach the column headers.',
  sortedBy: 'Sorted by {columns}',
  sortThen: ', then ',
  sortRemoved: 'Sort removed',
  ascending: 'ascending',
  descending: 'descending',
  editCell: 'Edit cell',
  setNull: 'Set NULL',
  setDefault: 'Set DEFAULT',
  insertRow: 'Insert row',
  save: 'Save',
  cancel: 'Cancel',
  editorName: 'Edit {column}',
  required: 'A value is required',
  invalidNumber: 'Enter a number',
  invalidInteger: 'Enter a whole number',
  invalidDecimal: 'Enter a decimal number',
  invalidBoolean: 'Enter true or false',
  invalidEnum: 'Choose one of the listed values',
  invalidDate: 'Enter a date as YYYY-MM-DD',
  invalidTime: 'Enter a time as HH:MM:SS',
  invalidTimestamp: 'Enter a date and time as YYYY-MM-DD HH:MM:SS',
  invalidJson: 'Enter valid JSON',
};
