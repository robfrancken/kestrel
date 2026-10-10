// Keeps the active cell visible (WP 1.9 item 5). Everything is in the scroll element's content coordinates:
// the sticky header covers `insets.top` of the window and the frozen pane `insets.left`, so a cell is only
// visible below and right of them. A pinned cell has no horizontal position: it never scrolls sideways.

export interface ScrollWindow {
  scrollTop: number;
  scrollLeft: number;
  height: number;
  width: number;
}

export interface CellBox {
  top: number;
  bottom: number;
  left: number | null;
  right: number | null;
}

export function scrollIntoView(
  view: ScrollWindow,
  cell: CellBox,
  insets: { top: number; left: number },
): { top: number; left: number } {
  let top = view.scrollTop;
  if (cell.top < top + insets.top) top = cell.top - insets.top;
  else if (cell.bottom > top + view.height) top = cell.bottom - view.height;
  let left = view.scrollLeft;
  if (cell.left !== null && cell.right !== null) {
    if (cell.left < left + insets.left) left = cell.left - insets.left;
    else if (cell.right > left + view.width) left = cell.right - view.width;
  }
  return { top: Math.max(0, top), left: Math.max(0, left) };
}
