// Rate limiting for job.progress (spec 02 §5.19: at most 4 per second). The first value goes out at once; values
// inside the interval coalesce into one trailing call with the latest value.

export interface Throttle<T> {
  push(value: T): void;
  /** Sends a pending value now. */
  flush(): void;
  /** Drops a pending value and stops the timer. */
  cancel(): void;
}

export function createThrottle<T>(intervalMs: number, send: (value: T) => void): Throttle<T> {
  let last = -Infinity;
  let pending: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const emit = (): void => {
    timer = null;
    if (!pending) return;
    const { value } = pending;
    pending = null;
    last = Date.now();
    send(value);
  };

  return {
    push(value) {
      pending = { value };
      if (timer) return;
      const wait = last + intervalMs - Date.now();
      if (wait <= 0) emit();
      else timer = setTimeout(emit, wait);
    },
    flush() {
      if (timer) clearTimeout(timer);
      emit();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
