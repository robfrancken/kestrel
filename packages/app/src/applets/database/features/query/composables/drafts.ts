import type { Draft } from '@suite/contracts';

// Draft autosave (WP 2.3 item 1, SQL-1): a change is saved through drafts.save within 1 s. A save that fails (the
// core restarting) stays pending and is retried until it lands, so a draft is never lost while the window lives.

export const SAVE_DELAY_MS = 300;
export const RETRY_DELAY_MS = 250;

export interface DraftSaver {
  /** Marks the draft changed; it is saved after SAVE_DELAY_MS without further changes. */
  schedule(): void;
  /** Saves a pending change now; resolves once it has landed or failed (a failure is retried later). */
  flush(): Promise<void>;
  /** Whether a change hasn't been saved yet. */
  pending(): boolean;
  dispose(): void;
}

export function createDraftSaver(options: {
  save(draft: Draft): Promise<void>;
  snapshot(): Draft;
  delayMs?: number;
  retryMs?: number;
}): DraftSaver {
  const delayMs = options.delayMs ?? SAVE_DELAY_MS;
  const retryMs = options.retryMs ?? RETRY_DELAY_MS;
  let dirty = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;

  const arm = (ms: number): void => {
    if (timer !== null) clearTimeout(timer);
    timer = disposed ? null : setTimeout(() => void flush(), ms);
  };

  async function flush(): Promise<void> {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    // One save at a time; a change made meanwhile is saved right after.
    if (inFlight) await inFlight.catch(() => undefined);
    if (!dirty) return;
    dirty = false;
    const draft = options.snapshot();
    inFlight = options.save(draft);
    try {
      await inFlight;
    } catch {
      dirty = true;
      arm(retryMs);
    } finally {
      inFlight = null;
    }
  }

  return {
    schedule() {
      dirty = true;
      arm(delayMs);
    },
    flush,
    pending: () => dirty || inFlight !== null,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
