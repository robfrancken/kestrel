// How wide the connection workspace's side panels are drawn (hunt 5, F10): their saved widths while the centre, the
// panes with the editor, keeps CENTER_MIN beside them; past that the right panel gives way first, then the sidebar
// (the explorer is how a connection is browsed), each down to its own minimum. The saved widths stay as they are, so
// a wider window gives them back.

/** The narrowest the centre gets while a side panel can still give way: a line of SQL and the tab's actions. */
export const CENTER_MIN = 320;
export const SIDEBAR_MIN = 180;
export const RIGHT_MIN = 200;

export interface SidePanel {
  open: boolean;
  /** Its saved width, in px. */
  saved: number;
  min: number;
}

/** The widths to draw the side panels at, in px (0 for a closed one), in a workspace `width` px wide. */
export function fitSides(
  width: number,
  sidebar: SidePanel,
  right: SidePanel,
  centerMin = CENTER_MIN,
): { sidebar: number; right: number } {
  const wanted = { sidebar: sidebar.open ? sidebar.saved : 0, right: right.open ? right.saved : 0 };
  // Not laid out yet (and always in DOM-less tests): nothing to fit.
  if (width <= 0) return wanted;
  let short = wanted.sidebar + wanted.right + centerMin - width;
  if (short <= 0) return wanted;
  const giveRight = right.open ? Math.min(short, Math.max(0, wanted.right - right.min)) : 0;
  short -= giveRight;
  const giveSidebar = sidebar.open ? Math.min(short, Math.max(0, wanted.sidebar - sidebar.min)) : 0;
  return { sidebar: wanted.sidebar - giveSidebar, right: wanted.right - giveRight };
}
