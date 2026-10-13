// Row and header heights (APP-3): from the grid font size the app sets in `--suite-grid-font-size`, and the density.
// At the default 12 px they are the 24/28 px rows of 03 §3 and 39/43 px two-line headers; a bigger font gets taller rows, so the virtualizer
// (which never measures DOM) still lays rows out at their real height.

export type Density = 'compact' | 'comfortable';

export const DEFAULT_FONT_SIZE = 12;

/** Room around the text in a row: compact rows are 24 px at 12 px, comfortable ones 28 px. */
const ROW_PADDING: Record<Density, number> = { compact: 8, comfortable: 12 };
/** The header buttons (filter, menu) are 18 px: the name line is never shorter. */
const HEADER_BUTTON = 18;

export function gridMetrics(fontSize: number, density: Density): { rowHeight: number; headerHeight: number } {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : DEFAULT_FONT_SIZE;
  const line = Math.round((size * 4) / 3);
  const rowHeight = line + ROW_PADDING[density];
  // Two lines (WP 1.9 §3): the name, then the type name at 10/12 of the font size.
  const typeLine = Math.round((size * 10) / 9);
  return { rowHeight, headerHeight: Math.max(line, HEADER_BUTTON) + typeLine + ROW_PADDING[density] };
}

/** The grid font size set on <html>, in px; the default when it isn't set. */
export function readDocumentFontSize(): number {
  if (typeof document === 'undefined') return DEFAULT_FONT_SIZE;
  const value = getComputedStyle(document.documentElement).getPropertyValue('--suite-grid-font-size');
  const size = Number.parseFloat(value);
  return Number.isFinite(size) && size > 0 ? size : DEFAULT_FONT_SIZE;
}
