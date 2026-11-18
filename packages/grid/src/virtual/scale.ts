// Scaled scrolling (C2 fix G4, DATA-1). Browsers cap an element's height: Chromium at 2^25 layout pixels, which
// page zoom and device scaling divide (16,777,216 CSS px at 2×), so 1,000,000 rows of 24 px can't get a canvas
// of their own height. Past MAX_SCROLL_HEIGHT the rows get a capped canvas and the scroll position maps linearly
// to an offset in the full-size content ("virtual offset"), exact at both ends. Rows still render at their real
// height around the viewport; only the scrollbar's resolution changes. Below the cap the mapping is the identity.
//
// Offsets are in content coordinates like the row virtualizer's: the header's height, then the rows.

/** The tallest rows canvas the grid makes: safe up to 4× zoom times device scaling. */
export const MAX_SCROLL_HEIGHT = 8_000_000;

export interface ScrollGeometry {
  rowCount: number;
  rowHeight: number;
  headerHeight: number;
  viewportHeight: number;
}

const fullHeight = (g: ScrollGeometry) => g.rowCount * g.rowHeight;

/** The rows canvas height: the rows' own height, capped. */
export const rowsHeight = (g: ScrollGeometry): number => Math.min(fullHeight(g), MAX_SCROLL_HEIGHT);

export const isScaled = (g: ScrollGeometry): boolean => fullHeight(g) > MAX_SCROLL_HEIGHT;

/** The furthest scroll position of the capped canvas and of the full-size content. */
function extents(g: ScrollGeometry): { real: number; virtual: number } {
  return {
    real: Math.max(0, g.headerHeight + rowsHeight(g) - g.viewportHeight),
    virtual: Math.max(0, g.headerHeight + fullHeight(g) - g.viewportHeight),
  };
}

const clamp = (value: number, max: number) => Math.min(Math.max(0, value), max);

/** The offset in the full-size content shown at `scrollTop`. */
export function virtualOffset(g: ScrollGeometry, scrollTop: number): number {
  if (!isScaled(g)) return scrollTop;
  const { real, virtual } = extents(g);
  // clientHeight is rounded: in a fractional-height viewport the browser stops up to a pixel short of `real`,
  // which past the cap would hide `ratio` px of the last rows. The last pixel counts as the end.
  if (scrollTop > real - 1) return virtual;
  return real > 0 ? (clamp(scrollTop, real) * virtual) / real : 0;
}

/** The scroll position that shows `offset` (rounded to a whole pixel: the scrollbar's resolution). */
export function scrollTopFor(g: ScrollGeometry, offset: number): number {
  if (!isScaled(g)) return offset;
  const { real, virtual } = extents(g);
  return virtual > 0 ? clamp(Math.round((clamp(offset, virtual) * real) / virtual), real) : 0;
}

/**
 * What moves the rows from their full-size place into the canvas at `scrollTop`, showing `offset` at the top. A row
 * at `p` then shows at `p + shift - scrollTop` = `p - round(offset)`: on a whole pixel, at most half a pixel from its
 * place. With a device scale the scroll position moves in fractions of a pixel (half pixels at 2x), so rounding
 * `scrollTop - offset` instead would add that fraction to the error: past the bottom at the end.
 */
export const rowShift = (scrollTop: number, offset: number): number => scrollTop - Math.round(offset);

/** The first row below the sticky header at `scrollTop`. */
export function firstVisibleRow(g: ScrollGeometry, scrollTop: number): number {
  return clamp(Math.floor(virtualOffset(g, scrollTop) / g.rowHeight), g.rowCount - 1);
}

/** The last row (at least partly) in the viewport at `scrollTop`. */
export function lastVisibleRow(g: ScrollGeometry, scrollTop: number): number {
  const bottom = virtualOffset(g, scrollTop) + g.viewportHeight - g.headerHeight;
  return clamp(Math.ceil(bottom / g.rowHeight) - 1, g.rowCount - 1);
}

export interface ScrollMap {
  /** The offset shown at the scroll position the browser reports. */
  toOffset(scrollTop: number): number;
  /** The scroll position to set to show `offset`; the map then reports `offset` exactly for it. */
  toScrollTop(offset: number): number;
}

/**
 * The mapping with memory for programmatic scrolls: a scaled scroll position stands for `ratio` pixels of content,
 * so scrolling a row into view would land up to half that off. The map remembers the offset it was asked for and
 * reports it while the browser stays at the scroll position it gave out; the user scrolling elsewhere forgets it.
 */
export function createScrollMap(geometry: () => ScrollGeometry): ScrollMap {
  let pin: { top: number; offset: number } | null = null;
  return {
    toOffset(scrollTop) {
      const g = geometry();
      if (!isScaled(g)) {
        pin = null;
        return scrollTop;
      }
      if (pin && Math.abs(scrollTop - pin.top) < 1) return Math.min(pin.offset, extents(g).virtual);
      pin = null;
      return virtualOffset(g, scrollTop);
    },
    toScrollTop(offset) {
      const g = geometry();
      if (!isScaled(g)) return offset;
      const exact = clamp(offset, extents(g).virtual);
      const top = scrollTopFor(g, exact);
      pin = { top, offset: exact };
      return top;
    },
  };
}
