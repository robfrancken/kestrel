import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, watch, type Ref } from 'vue';

import type { LaidColumn } from '../columns';
import { observeScroll } from './scroll';

// Column virtualization (WP 1.9 item 1) for the scrolling pane. Pinned columns and the gutter are always
// rendered, so the scrolling columns start after them (`paddingStart`).

export interface ColumnVirtualizerOptions {
  columns: () => readonly LaidColumn[];
  frozenWidth: () => number;
  overscan: number;
}

export function useColumnVirtualizer(
  scrollElement: Ref<HTMLElement | null>,
  options: ColumnVirtualizerOptions,
) {
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
    computed(() => {
      const columns = options.columns();
      return {
        horizontal: true,
        count: columns.length,
        getScrollElement: () => scrollElement.value,
        estimateSize: (index: number) => columns[index]?.width ?? 0,
        getItemKey: (index: number) => columns[index]?.key ?? index,
        paddingStart: options.frozenWidth(),
        overscan: options.overscan,
        // The row virtualizer's scroll listener, shared (./scroll.ts).
        observeElementOffset: (instance, cb) => {
          const el = instance.scrollElement;
          return el
            ? observeScroll(el, (_, scrollLeft, isScrolling) => cb(scrollLeft, isScrolling))
            : undefined;
        },
      };
    }),
  );
  // Widths and order live in the item sizes the virtualizer caches: re-measure when they change.
  watch(options.columns, () => virtualizer.value.measure());
  return virtualizer;
}
