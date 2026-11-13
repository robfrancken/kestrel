import { describe, expect, it } from 'vitest';

import {
  createScrollMap,
  firstVisibleRow,
  isScaled,
  lastVisibleRow,
  MAX_SCROLL_HEIGHT,
  rowShift,
  rowsHeight,
  scrollTopFor,
  virtualOffset,
  type ScrollGeometry,
} from '../virtual/scale';

// C2 fix G4 (DATA-1): results taller than the browser's maximum element height scroll through a capped canvas.
// The scroll position maps to a row offset with a scale factor; below the cap nothing changes.

const geometry = (rowCount: number): ScrollGeometry => ({
  rowCount,
  rowHeight: 24,
  headerHeight: 28,
  viewportHeight: 600,
});
/** The largest scrollTop the browser allows for the capped canvas. */
const maxScrollTop = (g: ScrollGeometry) => Math.max(0, g.headerHeight + rowsHeight(g) - g.viewportHeight);
const CAP_ROWS = MAX_SCROLL_HEIGHT / 24;

describe('scaled scrolling', () => {
  it('keeps the canvas below the cap the browser allows', () => {
    expect(MAX_SCROLL_HEIGHT).toBeLessThanOrEqual(8_000_000);
    expect(rowsHeight(geometry(10))).toBe(240);
    expect(rowsHeight(geometry(CAP_ROWS))).toBe(MAX_SCROLL_HEIGHT);
    expect(rowsHeight(geometry(CAP_ROWS + 1))).toBe(MAX_SCROLL_HEIGHT);
    expect(rowsHeight(geometry(50_000_000))).toBe(MAX_SCROLL_HEIGHT);
  });

  it('scales only past the cap', () => {
    expect(isScaled(geometry(10))).toBe(false);
    expect(isScaled(geometry(CAP_ROWS))).toBe(false);
    expect(isScaled(geometry(CAP_ROWS + 1))).toBe(true);
    expect(isScaled(geometry(699_058))).toBe(true);
  });

  it('is the identity below the cap, as before', () => {
    const g = geometry(10_000);
    for (const top of [0, 1, 777, 24 * 5_000, maxScrollTop(g)]) {
      expect(virtualOffset(g, top)).toBe(top);
      expect(scrollTopFor(g, top)).toBe(top);
    }
    expect(firstVisibleRow(g, 24 * 5_010)).toBe(5_010);
  });

  for (const rowCount of [10, 699_058, 1_000_000, 50_000_000]) {
    describe(`${rowCount.toLocaleString('en')} rows`, () => {
      const g = geometry(rowCount);

      it('shows the first row at the top', () => {
        expect(virtualOffset(g, 0)).toBe(0);
        expect(firstVisibleRow(g, 0)).toBe(0);
        expect(scrollTopFor(g, 0)).toBe(0);
      });

      it('shows the last row fully at the very end', () => {
        const end = maxScrollTop(g);
        const offset = virtualOffset(g, end);
        expect(lastVisibleRow(g, end)).toBe(rowCount - 1);
        // The viewport's bottom edge reaches the last row's bottom edge in the full-size content.
        expect(offset + g.viewportHeight).toBeGreaterThanOrEqual(g.headerHeight + rowCount * 24 - 0.001);
        expect(scrollTopFor(g, offset)).toBe(end);
      });

      it('maps scroll positions to rows and back, monotonically', () => {
        const end = maxScrollTop(g);
        let previous = -1;
        for (let step = 0; step <= 100; step++) {
          const top = Math.round((end * step) / 100);
          const row = firstVisibleRow(g, top);
          expect(row).toBeGreaterThanOrEqual(previous);
          expect(row).toBeLessThan(rowCount);
          previous = row;
          expect(scrollTopFor(g, virtualOffset(g, top))).toBe(top);
        }
      });

      it('reaches every row: any row offset has a scroll position within half a scrollbar step of it', () => {
        const maxOffset = Math.max(0, rowCount * 24 + 28 - 600);
        const offset = Math.min(Math.floor(rowCount * 0.73) * 24, maxOffset);
        const top = scrollTopFor(g, offset);
        expect(top).toBeGreaterThanOrEqual(0);
        expect(top).toBeLessThanOrEqual(maxScrollTop(g));
        const ratio = isScaled(g) ? (rowCount * 24 + 28 - 600) / maxScrollTop(g) : 1;
        expect(Math.abs(virtualOffset(g, top) - offset)).toBeLessThanOrEqual(ratio / 2 + 0.001);
      });
    });
  }

  it('maps the cap boundary continuously', () => {
    const below = geometry(CAP_ROWS);
    const above = geometry(CAP_ROWS + 1);
    const top = maxScrollTop(below);
    // One more row past the cap moves a given scroll position by at most one row, never a jump.
    expect(Math.abs(virtualOffset(above, top) - virtualOffset(below, top))).toBeLessThanOrEqual(24);
  });

  it('treats the last pixel of a fractional scroll range as the end', () => {
    // A 600.4 px viewport reports clientHeight 600: the browser stops 0.4 px short of the computed range, which
    // past the cap is 0.4 × ratio px of rows (36 px at 30,000,000 rows).
    for (const rowCount of [1_000_000, 30_000_000]) {
      const g = geometry(rowCount);
      const end = maxScrollTop(g);
      expect(virtualOffset(g, end - 0.4)).toBe(virtualOffset(g, end));
      expect(lastVisibleRow(g, end - 0.6)).toBe(rowCount - 1);
    }
  });

  // Daily run of 2026-11-14: at device scale 2 the scroll position moves in half pixels, and rounding the shift
  // itself left the last row half a pixel below the viewport.
  it('places rows on whole pixels, and the last one flush with the bottom, at half-pixel scroll positions', () => {
    for (const rowCount of [1_000_000, 30_000_000]) {
      const g = geometry(rowCount);
      const end = maxScrollTop(g) - 0.5;
      const offset = virtualOffset(g, end);
      const lastTop = g.headerHeight + (rowCount - 1) * g.rowHeight;
      const shown = lastTop + rowShift(end, offset) - end;
      expect(shown + g.rowHeight).toBe(g.viewportHeight);
      // A viewport of 318.5 px (clientHeight reads 319): the last row ends inside it, at most half a pixel short.
      const half = { ...g, viewportHeight: 318.5 };
      const halfEnd = maxScrollTop(half) - 0.5;
      const bottom = lastTop + rowShift(halfEnd, virtualOffset(half, halfEnd)) - halfEnd + g.rowHeight;
      expect(bottom).toBeLessThanOrEqual(318.5);
      expect(bottom).toBeGreaterThanOrEqual(318);
      for (const top of [1234.5, 4_000_000.5]) {
        const placed = g.headerHeight + 7 * g.rowHeight + rowShift(top, virtualOffset(g, top)) - top;
        expect(Number.isInteger(placed)).toBe(true);
      }
    }
  });

  it('clamps out-of-range scroll positions and offsets', () => {
    const g = geometry(1_000_000);
    expect(virtualOffset(g, -50)).toBe(0);
    expect(virtualOffset(g, maxScrollTop(g) + 1_000)).toBe(virtualOffset(g, maxScrollTop(g)));
    expect(scrollTopFor(g, -50)).toBe(0);
    expect(scrollTopFor(g, 1e12)).toBe(maxScrollTop(g));
  });

  it('handles a viewport taller than the rows', () => {
    const g = { ...geometry(3), viewportHeight: 2_000 };
    expect(virtualOffset(g, 0)).toBe(0);
    expect(lastVisibleRow(g, 0)).toBe(2);
  });
});

describe('createScrollMap', () => {
  it('lands exactly on an offset it was asked to scroll to, until the user scrolls elsewhere', () => {
    let g = geometry(1_000_000);
    const map = createScrollMap(() => g);
    const wanted = 777_777 * 24;
    const top = map.toScrollTop(wanted);
    expect(top).toBe(scrollTopFor(g, wanted));
    // The browser reports the scroll position it was given: the map returns the exact offset, not the rounded one.
    expect(map.toOffset(top)).toBe(wanted);
    expect(map.toOffset(top + 0.5)).toBe(wanted);
    // The user scrolls on: the plain mapping again.
    expect(map.toOffset(top + 3)).toBe(virtualOffset(g, top + 3));
    expect(map.toOffset(top)).toBe(virtualOffset(g, top));
    // Below the cap the map is the identity and ignores pins.
    g = geometry(100);
    expect(map.toScrollTop(500)).toBe(500);
    expect(map.toOffset(17)).toBe(17);
  });

  it('clamps the offsets it scrolls to', () => {
    const g = geometry(1_000_000);
    const map = createScrollMap(() => g);
    const top = map.toScrollTop(1e12);
    expect(top).toBe(maxScrollTop(g));
    expect(map.toOffset(top)).toBe(virtualOffset(g, maxScrollTop(g)));
  });
});
