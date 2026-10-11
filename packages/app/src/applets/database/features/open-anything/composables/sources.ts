import type { ObjectKind, ObjectRef } from '@suite/contracts';

// Open Anything's sources and actions (WP 2.1 item 8): objects from schema.search, saved queries, connections and
// recent objects; each item's default action goes through command ids, with fallbacks while a command's feature
// isn't built yet.

/** Kinds whose default action opens their data (table → data). */
const DATA_KINDS = new Set<ObjectKind>(['table', 'view', 'materializedView', 'partition', 'foreignTable']);

export function objectAction(
  ref: ObjectRef,
  exists: (commandId: string) => boolean,
  newTab: boolean,
): { command: string; args: Record<string, unknown> } | null {
  if (DATA_KINDS.has(ref.kind) && exists('tableBrowser.open'))
    return { command: 'tableBrowser.open', args: newTab ? { ref, newTab: true } : { ref } };
  return exists('explorer.showDdl') ? { command: 'explorer.showDdl', args: { ref } } : null;
}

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
