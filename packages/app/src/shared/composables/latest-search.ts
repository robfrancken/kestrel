// Search-as-you-type for the explorer filter and Open Anything.

/**
 * Runs `search` 100 ms after the last change (spec 03 §12). A newer text aborts the request in flight, and a
 * response that arrives after a newer text was set is dropped, so stale results never overwrite fresh ones.
 */
export function createLatestSearch<T>(
  search: (text: string, signal: AbortSignal) => Promise<T>,
  apply: (result: T | null) => void,
  delayMs = 100,
): { set(text: string): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
  };
  return {
    set(text) {
      cancel();
      if (text.trim() === '') {
        apply(null);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        const mine = new AbortController();
        controller = mine;
        search(text, mine.signal).then(
          (result) => {
            if (!mine.signal.aborted) apply(result);
          },
          () => undefined,
        );
      }, delayMs);
    },
    dispose: cancel,
  };
}
