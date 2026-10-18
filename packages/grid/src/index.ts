// <DataGrid> (spec 02 §9.4).
export { default as DataGrid } from './DataGrid.vue';

// WP 0.2: the grid's contract types (spec 02 §9.4).
export type { GridColumn, GridEditState, GridMenuItem, GridTarget, RowSource } from './types';

// The grid's own text, for the owner to localize (`labels` prop).
export type { GridLabels } from './labels';

// An `editor-<column key>` slot's props (database 1.x §3.3).
export type { EditMove, EditorSlotProps } from './editing/editor';

// The grid's clipboard parser (database 1.x §4.2): a command that reads the clipboard itself parses it the way Mod+V
// does.
export { parseClipboard, type ClipboardFormat } from './clipboard/parse';

// The performance mark a grid sets when it first paints rows (04 §6).
export { FIRST_ROWS_MARK } from './first-rows-mark';
