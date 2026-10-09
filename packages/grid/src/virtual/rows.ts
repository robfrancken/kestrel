import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, watch, type Ref } from 'vue';

// Row virtualization (WP 1.9 item 1). Rows have one fixed height from the density, so the virtualizer never
// measures DOM; the header sits above the rows inside the same scroll element, hence `paddingStart`.

export interface RowVirtualizerOptions {
  count: () => number;
  rowHeight: () => number;
  headerHeight: () => number;
  overscan: number;
}

export function useRowVirtualizer(scrollElement: Ref<HTMLElement | null>, options: RowVirtualizerOptions) {
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
    computed(() => ({
      count: options.count(),
      getScrollElement: () => scrollElement.value,
      estimateSize: () => options.rowHeight(),
      paddingStart: options.headerHeight(),
      overscan: options.overscan,
    })),
  );
  // The virtualizer caches sizes per item: a density change must drop them.
  watch(options.rowHeight, () => virtualizer.value.measure());
  return virtualizer;
}
