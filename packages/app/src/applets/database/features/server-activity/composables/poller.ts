import { toSuiteError, type SuiteError } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

// Auto-refresh for the Server activity tab (WP 5.10 plan §2.4, ACT-3). Single flight: the next load is scheduled
// `intervalMs()` after the last one finished (setTimeout, never setInterval), and a refresh asked for while one runs
// joins it, so two requests are never in flight. It pauses while `active()` is false (the tab or its applet isn't on
// screen, or the window is hidden) and refreshes at once on return. A failed load stops it until a refresh succeeds:
// a dropped connection gets one error, not one every 2 s.

export interface Poller {
  /** Loads now; while a load is in flight, resolves with that one instead. Never rejects: see `error`. */
  refresh(): Promise<void>;
  /** Re-reads `intervalMs()` and `active()` after either changed. */
  reschedule(): void;
  readonly loading: Readonly<ShallowRef<boolean>>;
  /** The last load's failure, until a load succeeds. */
  readonly error: Readonly<ShallowRef<SuiteError | null>>;
  /** Aborts the load in flight; nothing loads after it. */
  dispose(): void;
}

export function createPoller(opts: {
  load(signal: AbortSignal): Promise<void>;
  /** 0 = off. */
  intervalMs(): number;
  active(): boolean;
}): Poller {
  const loading = shallowRef(false);
  const error = shallowRef<SuiteError | null>(null);
  let inFlight: Promise<void> | null = null;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;
  let disposed = false;

  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  function schedule(): void {
    clear();
    const interval = opts.intervalMs();
    if (disposed || paused || inFlight || error.value !== null || interval <= 0) return;
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, interval);
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (inFlight) return inFlight;
    clear();
    const current = (controller = new AbortController());
    loading.value = true;
    inFlight = opts
      .load(current.signal)
      .then(
        () => {
          error.value = null;
        },
        (cause: unknown) => {
          if (!current.signal.aborted) error.value = toSuiteError(cause);
        },
      )
      .finally(() => {
        inFlight = null;
        loading.value = false;
        schedule();
      });
    return inFlight;
  }

  function reschedule(): void {
    if (disposed) return;
    if (!opts.active()) {
      paused = true;
      clear();
      return;
    }
    if (paused) {
      paused = false;
      if (opts.intervalMs() > 0 && error.value === null) {
        void refresh();
        return;
      }
    }
    schedule();
  }

  return {
    refresh,
    reschedule,
    loading,
    error,
    dispose() {
      disposed = true;
      clear();
      controller?.abort();
    },
  };
}
