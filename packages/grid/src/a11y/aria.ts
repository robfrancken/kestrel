// WAI-ARIA grid indexes (WP 1.9 item 10). The DOM holds only a window of rows and columns, so every row and
// cell says where it sits in the whole grid: aria-rowindex counts the header row as 1, aria-colindex counts
// the visible columns in display order from 1. Cell ids let the focused grid point at the active cell with
// aria-activedescendant, and let each row own its cells in the scrolling pane with aria-owns.

export const ariaRowIndex = (row: number) => row + 2;
export const ariaColIndex = (pos: number) => pos + 1;
export const cellId = (gridId: string, row: number, pos: number) => `${gridId}-r${row}-c${pos}`;
