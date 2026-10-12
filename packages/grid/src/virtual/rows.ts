import { observeElementOffset, observeElementRect, useVirtualizer } from '@tanstack/vue-virtual';
import { computed, ref, watch, type Ref } from 'vue';

import { createScrollMap, isScaled, rowsHeight, type ScrollGeometry } from './scale';

// Row virtualization (WP 1.9 item 1). Rows have one fixed height from the density, so the virtualizer never
// measures DOM; the header sits above the rows inside the same scroll element, hence `paddingStart`.
//
// Results taller than the browser's maximum element height scroll through a capped canvas (./scale.ts): the
// virtualizer is fed the offset in the full-size content instead of the scroll position, and `shift` is what
// moves its row positions back into the canvas, next to the scroll position. Below the cap `shift` stays 0.

export interface RowVirtualizerOptions {
  count: () => number;
  rowHeight: () => number;
  headerHeight: () => number;
  overscan: number;
}

export function useRowVirtualizer(scrollElement: Ref<HTMLElement | null>, options: RowVirtualizerOptions) {
  const geometry = (): ScrollGeometry => {
    const el = scrollElement.value;
    return {
      rowCount: options.count(),
      rowHeight: options.rowHeight(),
      headerHeight: options.headerHeight(),
      viewportHeight: el ? el.clientHeight || el.offsetHeight : 0,
    };
  };
  const map = createScrollMap(geometry);
  /** Added to a row's full-size position to place it in the canvas: the scroll position minus the offset. */
  const shift = ref(0);
  let report: ((offset: number, isScrolling: boolean) => void) | null = null;
  const sync = (scrollTop: number, isScrolling: boolean) => {
    const offset = map.toOffset(scrollTop);
    shift.value = Math.round(scrollTop - offset);
    report?.(offset, isScrolling);
  };

  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
    computed(() => ({
      count: options.count(),
      getScrollElement: () => scrollElement.value,
      estimateSize: () => options.rowHeight(),
      paddingStart: options.headerHeight(),
      overscan: options.overscan,
      observeElementOffset: (instance, cb) => {
        report = cb;
        return observeElementOffset(instance, (scrollTop, isScrolling) => sync(scrollTop, isScrolling));
      },
      // The viewport's height is part of the mapping: a resize moves the offset at the same scroll position.
      observeElementRect: (instance, cb) =>
        observeElementRect(instance, (rect) => {
          cb(rect);
          if (scrollElement.value && isScaled(geometry())) sync(scrollElement.value.scrollTop, false);
        }),
    })),
  );
  // The virtualizer caches sizes per item: a density change must drop them.
  watch(options.rowHeight, () => virtualizer.value.measure());
  // A new row count or row height changes the mapping of the current scroll position.
  watch([options.count, options.rowHeight, options.headerHeight], () => {
    if (scrollElement.value) sync(scrollElement.value.scrollTop, false);
  });

  return {
    virtualizer,
    shift,
    /** The rows canvas height: the rows' own height, capped at what the browser allows. */
    canvasHeight: computed(() => rowsHeight(geometry())),
    /** The offset in the full-size content at the top of the viewport. */
    offset: () => map.toOffset(scrollElement.value?.scrollTop ?? 0),
    /** Scrolls so `offset` is at the top of the viewport, exactly, even past the cap. */
    scrollToOffset: (offset: number): void => {
      const el = scrollElement.value;
      if (!el) return;
      const top = map.toScrollTop(offset);
      // An offset within the scroll position's step leaves scrollTop alone, so no scroll event reports it.
      if (top === el.scrollTop) sync(top, false);
      else el.scrollTop = top;
    },
  };
}
