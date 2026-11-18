import type { ProtocolClient } from './client';

// The host's bookkeeping (WP 5.1 §3.2.3): how long a start waits after a run of crashes, and when a driver is idle.

/** Crashes within this window count towards the back-off. */
const CRASH_WINDOW_MS = 60_000;
/** The waits after the 3rd, 4th, 5th and later crashes in a row. */
const BACKOFF_MS = [1_000, 5_000, 30_000, 60_000];
/** A process up this long resets the count. */
const STABLE_MS = 10 * 60_000;

/** Unexpected exits, and how long the next start must wait: after 3 within 60 s, 1 s, then 5 s, 30 s and 60 s. */
export function createCrashBackoff(now: () => number) {
  /** Oldest first; cleared by a process that stayed up 10 minutes. */
  let crashes: number[] = [];
  return {
    /** A process started at `startedAt` ended unexpectedly. */
    crashed(startedAt: number): void {
      if (now() - startedAt >= STABLE_MS) crashes = [];
      crashes.push(now());
    },
    /** Milliseconds until a start may run; 0 now. */
    wait(): number {
      const last = crashes.at(-1);
      const third = crashes.at(-3);
      if (last === undefined || third === undefined || last - third > CRASH_WINDOW_MS) return 0;
      const wait = BACKOFF_MS[Math.min(crashes.length - 3, BACKOFF_MS.length - 1)] ?? 0;
      return Math.max(0, last + wait - now());
    },
  };
}

/**
 * The driver's sessions and calls in flight: with neither for `idleMs`, `onIdle` runs. `track` wraps a client so each
 * call counts, sessions are followed as they open, close and are lost, and the timer restarts on every change.
 */
export function createActivity(idleMs: number, onIdle: () => void) {
  const sessions = new Set<string>();
  let inflight = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  /** Restarts the idle timer when nothing is open or running. */
  const touch = (): void => {
    stopTimer();
    if (sessions.size > 0 || inflight > 0) return;
    timer = setTimeout(() => {
      timer = null;
      if (sessions.size === 0 && inflight === 0) onIdle();
    }, idleMs);
    timer.unref?.();
  };
  return {
    touch,
    /** The process is gone: nothing is open, and no timer runs. */
    reset(): void {
      sessions.clear();
      inflight = 0;
      stopTimer();
    },
    track(client: ProtocolClient): ProtocolClient {
      const wrapper = Object.create(client) as ProtocolClient;
      wrapper.request = (method, params, opts) => {
        inflight++;
        touch();
        if (method === 'session.close') sessions.delete((params as { sessionId: string }).sessionId);
        return client
          .request(method, params, opts)
          .then((result) => {
            if (method === 'session.open') sessions.add((result as { sessionId: string }).sessionId);
            return result;
          })
          .finally(() => {
            inflight--;
            touch();
          });
      };
      client.onNotification('session.lost', ({ sessionId }) => {
        sessions.delete(sessionId);
        touch();
      });
      return wrapper;
    },
  };
}
