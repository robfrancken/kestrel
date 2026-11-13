import { observeElementRect, useVirtualizer } from '@tanstack/vue-virtual';
import { computed, ref, shallowRef, watch, watchEffect, type Ref } from 'vue';

import { createScrollMap, isScaled, rowShift, rowsHeight, type ScrollGeometry } from './scale';
import { observeScroll } from './scroll';

// Row virtualization (WP 1.9 item 1). Rows have one fixed height from the density, so the virtualizer never
// measures DOM; the header sits above the rows inside the same scroll element, hence `paddingStart`.
//
// Results taller than the browser's maximum element height scroll through a capped canvas (./scale.ts): the
// virtualizer is fed the offset in the full-size content instead of the scroll position, and `shift` is what
// moves its row positions back into the canvas, next to the scroll position. Below the cap `shift` stays 0.
// There the grid also takes the wheel: the browser would move the scroll position, and so the rows, `ratio` times
// further than the wheel asked (90 times at 30,000,000 rows); it moves the content 1:1 instead.

export interface RowVirtualizerOptions {
  count: () => number;
  rowHeight: () => number;
  headerHeight: () => number;
  overscan: number;
}

export function useRowVirtualizer(scrollElement: Ref<HTMLElement | null>, options: RowVirtualizerOptions) {
  /**
   * The viewport's height to the fraction of a pixel, as a ResizeObserver reports its content box (the viewport has
   * no padding or border, so that is the area clientHeight measures). clientHeight rounds it: a 318.5 px viewport
   * (a layout at device scale 2) reads 319, and the end of a scaled scroll would leave the last row half a pixel
   * below the bottom.
   */
  const contentHeight = shallowRef<number | null>(null);
  const geometry = (): ScrollGeometry => {
    const el = scrollElement.value;
    return {
      rowCount: options.count(),
      rowHeight: options.rowHeight(),
      headerHeight: options.headerHeight(),
      viewportHeight: el ? (contentHeight.value ?? (el.clientHeight || el.offsetHeight)) : 0,
    };
  };
  const map = createScrollMap(geometry);
  const scaled = computed(() => isScaled(geometry()));
  /** Added to a row's full-size position to place it in the canvas: the scroll position minus the offset. */
  const shift = ref(0);
  let report: ((offset: number, isScrolling: boolean) => void) | null = null;
  /** The offset last reported to the virtualizer. */
  let current = 0;
  const sync = (scrollTop: number, isScrolling: boolean) => {
    const offset = map.toOffset(scrollTop);
    current = offset;
    shift.value = rowShift(scrollTop, offset);
    report?.(offset, isScrolling);
  };

  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
    computed(() => ({
      count: options.count(),
      getScrollElement: () => scrollElement.value,
      estimateSize: () => options.rowHeight(),
      paddingStart: options.headerHeight(),
      overscan: options.overscan,
      // The column virtualizer shares this scroll listener (./scroll.ts).
      observeElementOffset: (instance, cb) => {
        report = cb;
        const el = instance.scrollElement;
        return el
          ? observeScroll(el, (scrollTop, _, isScrolling) => sync(scrollTop, isScrolling))
          : undefined;
      },
      // The viewport's height is part of the mapping: a resize moves the offset at the same scroll position.
      observeElementRect: (instance, cb) =>
        observeElementRect(instance, (rect) => {
          cb(rect);
          if (scrollElement.value && isScaled(geometry())) sync(scrollElement.value.scrollTop, false);
        }),
    })),
  );
  watchEffect((onCleanup) => {
    const el = scrollElement.value;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      contentHeight.value = entry?.contentRect.height || null;
      if (isScaled(geometry())) sync(el.scrollTop, false);
    });
    observer.observe(el);
    onCleanup(() => {
      observer.disconnect();
      contentHeight.value = null;
    });
  });
  // The virtualizer caches sizes per item: a density change must drop them.
  watch(options.rowHeight, () => virtualizer.value.measure());
  // A new row count or row height changes the mapping of the current scroll position. Past the cap (before or
  // after) the content stays where it is and the scrollbar moves: rows streaming in would otherwise slide the
  // rows on screen forward with every batch.
  watch([options.count, options.rowHeight, options.headerHeight, scaled], (_, [, , , wasScaled]) => {
    const el = scrollElement.value;
    if (!el) return;
    if (scaled.value || wasScaled) scrollToOffset(current);
    else sync(el.scrollTop, false);
  });

  const scrollToOffset = (offset: number): void => {
    const el = scrollElement.value;
    if (!el) return;
    const top = map.toScrollTop(offset);
    // An offset within the scroll position's step leaves scrollTop alone, so no scroll event reports it.
    if (top === el.scrollTop) sync(top, false);
    else el.scrollTop = top;
  };

  const onWheel = (event: WheelEvent) => {
    const el = scrollElement.value;
    const g = geometry();
    // Ctrl+wheel is the browser's pinch-zoom; a sideways-only wheel scrolls natively.
    if (!el || event.ctrlKey || event.deltaY === 0 || !isScaled(g)) return;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? g.rowHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? g.viewportHeight - g.headerHeight
          : 1;
    event.preventDefault();
    if (event.deltaX) el.scrollLeft += event.deltaX * unit;
    scrollToOffset(map.toOffset(el.scrollTop) + event.deltaY * unit);
  };
  // Non-passive: the handler cancels the native scroll. Only past the cap is it there at all: a non-passive
  // listener makes every wheel gesture wait for the main thread.
  watchEffect((onCleanup) => {
    const el = scrollElement.value;
    if (!el || !scaled.value) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => el.removeEventListener('wheel', onWheel));
  });

  return {
    virtualizer,
    shift,
    /** The rows canvas height: the rows' own height, capped at what the browser allows. */
    canvasHeight: computed(() => rowsHeight(geometry())),
    /** Whether the rows are past the cap and scroll through the scaled mapping. */
    scaled,
    /** The viewport's height to the fraction of a pixel, where clientHeight rounds it. */
    viewportHeight: () => geometry().viewportHeight,
    /** The offset in the full-size content at the top of the viewport. */
    offset: () => map.toOffset(scrollElement.value?.scrollTop ?? 0),
    /** Scrolls so `offset` is at the top of the viewport, exactly, even past the cap. */
    scrollToOffset,
  };
}
