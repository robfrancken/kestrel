/**
 * Calls `fn` once, `ms` after the first `trigger()` of a window; triggers during the window add nothing. A steady
 * stream of triggers still calls `fn` every `ms`, unlike a debounce that restarts its timer.
 */
export function debounce(ms: number, fn: () => void): { trigger(): void; cancel(): void } {
  let timer: NodeJS.Timeout | null = null;
  return {
    trigger() {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
      timer.unref?.();
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
