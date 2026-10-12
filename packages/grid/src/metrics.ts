// Row and header heights (APP-3): from the grid font size the app sets in `--ft-grid-font-size`, and the density.
// At the default 12 px they are the 24/28 px rows of 03 §3; a bigger font gets taller rows, so the virtualizer
// (which never measures DOM) still lays rows out at their real height.

export type Density = 'compact' | 'comfortable';

export const DEFAULT_FONT_SIZE = 12;

/** Room around the text in a row: compact rows are 24 px at 12 px, comfortable ones 28 px. */
const ROW_PADDING: Record<Density, number> = { compact: 8, comfortable: 12 };
/** The header is a little taller than a row. */
const HEADER_EXTRA = 4;

export function gridMetrics(fontSize: number, density: Density): { rowHeight: number; headerHeight: number } {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : DEFAULT_FONT_SIZE;
  const rowHeight = Math.round((size * 4) / 3) + ROW_PADDING[density];
  return { rowHeight, headerHeight: rowHeight + HEADER_EXTRA };
}

/** The grid font size set on <html>, in px; the default when it isn't set. */
export function readDocumentFontSize(): number {
  if (typeof document === 'undefined') return DEFAULT_FONT_SIZE;
  const value = getComputedStyle(document.documentElement).getPropertyValue('--ft-grid-font-size');
  const size = Number.parseFloat(value);
  return Number.isFinite(size) && size > 0 ? size : DEFAULT_FONT_SIZE;
}
