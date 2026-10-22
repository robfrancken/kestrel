import { suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPoller } from '../composables/poller';

// Auto-refresh (WP 5.10 plan §2.4, ACT-3): never two loads at once, the next one `interval` after the last finished,
// paused while the tab isn't on screen, stopped by a failure until a refresh succeeds.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A load that takes `ms`, counting how many run at once. */
function slowLoad(ms: number) {
  const state = { calls: 0, running: 0, most: 0, fail: false, signals: [] as AbortSignal[] };
  const load = (signal: AbortSignal): Promise<void> => {
    state.calls++;
    state.running++;
    state.most = Math.max(state.most, state.running);
    state.signals.push(signal);
    return new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        state.running--;
        if (state.fail) reject(suiteError('CONNECTION_LOST', 'gone'));
        else resolve();
      }, ms);
    });
  };
  return { state, load };
}

/** Refreshes and lets the load's own `ms` pass. */
async function refreshed(poller: ReturnType<typeof createPoller>, ms: number): Promise<void> {
  const done = poller.refresh();
  await vi.advanceTimersByTimeAsync(ms);
  await done;
}

describe('createPoller', () => {
  it('never starts a load while one is in flight', async () => {
    const { state, load } = slowLoad(5000);
    const poller = createPoller({ load, intervalMs: () => 2000, active: () => true });
    void poller.refresh();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(state.most).toBe(1);
    // 0–5 s, then 7–12 s, then 14 s on.
    expect(state.calls).toBe(3);
    poller.dispose();
  });

  it('schedules the next load after the previous one finishes', async () => {
    const { state, load } = slowLoad(100);
    const poller = createPoller({ load, intervalMs: () => 2000, active: () => true });
    await refreshed(poller, 100);
    expect(state.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(state.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.calls).toBe(2);
    poller.dispose();
  });

  it('a refresh while a load runs joins it', async () => {
    const { state, load } = slowLoad(1000);
    const poller = createPoller({ load, intervalMs: () => 0, active: () => true });
    const first = poller.refresh();
    const second = poller.refresh();
    expect(poller.loading.value).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(state.calls).toBe(1);
    expect(poller.loading.value).toBe(false);
  });

  it('loads only when asked while auto-refresh is off', async () => {
    const { state, load } = slowLoad(10);
    const poller = createPoller({ load, intervalMs: () => 0, active: () => true });
    await refreshed(poller, 10);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.calls).toBe(1);
  });

  it('pauses while inactive, and refreshes at once on return', async () => {
    const { state, load } = slowLoad(10);
    let active = true;
    const poller = createPoller({ load, intervalMs: () => 2000, active: () => active });
    await refreshed(poller, 10);
    active = false;
    poller.reschedule();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.calls).toBe(1);
    active = true;
    poller.reschedule();
    await vi.advanceTimersByTimeAsync(10);
    expect(state.calls).toBe(2);
    poller.dispose();
  });

  it('stops after a failure until a refresh succeeds', async () => {
    const { state, load } = slowLoad(10);
    const poller = createPoller({ load, intervalMs: () => 2000, active: () => true });
    state.fail = true;
    await refreshed(poller, 10);
    expect(poller.error.value).toMatchObject({ code: 'CONNECTION_LOST' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.calls).toBe(1);
    state.fail = false;
    await refreshed(poller, 10);
    expect(poller.error.value).toBeNull();
    await vi.advanceTimersByTimeAsync(2010);
    expect(state.calls).toBe(3);
    poller.dispose();
  });

  it('takes a new interval at once', async () => {
    const { state, load } = slowLoad(10);
    let interval = 10_000;
    const poller = createPoller({ load, intervalMs: () => interval, active: () => true });
    await refreshed(poller, 10);
    interval = 2000;
    poller.reschedule();
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.calls).toBe(2);
    interval = 0;
    poller.reschedule();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.calls).toBe(2);
  });

  it('dispose aborts the load in flight and schedules nothing more', async () => {
    const { state, load } = slowLoad(1000);
    const poller = createPoller({ load, intervalMs: () => 2000, active: () => true });
    void poller.refresh();
    poller.dispose();
    expect(state.signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.calls).toBe(1);
  });
});
