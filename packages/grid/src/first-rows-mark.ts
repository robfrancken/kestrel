import { watch, type WatchStopHandle } from 'vue';

import type { RowSource } from './types';

/** The `performance` mark set when a grid first paints real rows (04 §6, PERF-3 and PERF-4). */
export const FIRST_ROWS_MARK = 'grid-first-rows';

/**
 * Sets {@link FIRST_ROWS_MARK} once, on the first frame after the source has its first row cached. Benchmarks and
 * E2E tests read the latest mark, so every grid sets its own.
 */
export function markFirstRows(source: RowSource, now: () => void = defaultMark): WatchStopHandle {
  let marked = false;
  const stop = watch(
    () => [source.version.value, source.rowCount.value],
    () => {
      if (marked || source.rowCount.value === 0 || source.getRow(0) === undefined) return;
      // The first call can come from `immediate`, before `stop` exists, so a flag guards repeats.
      marked = true;
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => now());
      else now();
    },
    { immediate: true },
  );
  return stop;
}

function defaultMark(): void {
  if (typeof performance !== 'undefined' && typeof performance.mark === 'function')
    performance.mark(FIRST_ROWS_MARK);
}
