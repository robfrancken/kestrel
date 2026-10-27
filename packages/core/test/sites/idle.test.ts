import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { idleWatch, type IdleDeps } from '#core/applets/sites/idle';

// Idle-suspend (sites Phase 3 plan §3.6, Q16): with sites.idleMinutes set, a running site the router served nothing
// for that long is stopped, marked suspended, unless a share, a branch run or a fix task keeps it busy. A request then
// wakes it, but only through the approved launch plan with nothing to ask: a site that needs approval stays stopped,
// and its waiting requests get the stopped page. 0 never suspends.

const MINUTE = 60_000;

function setup(options: { minutes?: number; busy?: boolean; startable?: boolean } = {}) {
  const state = {
    minutes: options.minutes ?? 10,
    running: new Set(['shop']),
    busy: options.busy ?? false,
    startable: options.startable ?? true,
  };
  const calls = { suspend: [] as string[], start: [] as string[], changed: 0 };
  const deps: IdleDeps = {
    minutes: () => state.minutes,
    running: () => [...state.running],
    busy: () => state.busy,
    async suspend(siteId) {
      calls.suspend.push(siteId);
      state.running.delete(siteId);
      return Promise.resolve();
    },
    async start(siteId) {
      calls.start.push(siteId);
      await Promise.resolve();
      if (state.startable) state.running.add(siteId);
      return state.startable;
    },
    siteOf: (host) => (host === 'shop.localhost' || host === 'shop.test' ? 'shop' : null),
    changed: () => void (calls.changed += 1),
    now: () => Date.now(),
  };
  const idle = idleWatch(deps);
  idle.started('shop');
  return { idle, state, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('idleWatch', () => {
  it('suspends a site the router served nothing for idleMinutes, and its route then wakes it', async () => {
    const { idle, calls } = setup();

    await vi.advanceTimersByTimeAsync(10 * MINUTE + 30_000);

    expect(calls.suspend).toEqual(['shop']);
    expect(idle.isSuspended('shop')).toBe(true);
    expect(idle.wakes('shop')).toBe(true);
    expect(calls.changed).toBeGreaterThan(0);
    idle.stop();
  });

  it('keeps a site the router keeps serving', async () => {
    const { idle, calls } = setup();
    for (let minute = 0; minute < 30; minute += 5) {
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      idle.touch(['shop.test']);
    }

    expect(calls.suspend).toEqual([]);
    idle.stop();
  });

  it('keeps a site busy with a share, a branch run or a fix task', async () => {
    const { idle, calls } = setup({ busy: true });

    await vi.advanceTimersByTimeAsync(60 * MINUTE);

    expect(calls.suspend).toEqual([]);
    idle.stop();
  });

  it('never suspends with idleMinutes 0', async () => {
    const { idle, calls } = setup({ minutes: 0 });

    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);

    expect(calls.suspend).toEqual([]);
    idle.stop();
  });

  it('wakes a suspended site once for many requests, and counts its idle time again', async () => {
    const { idle, calls } = setup();
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 30_000);

    await Promise.all([idle.wake('shop.localhost'), idle.wake('shop.test'), idle.wake('blog.localhost')]);

    expect(calls.start).toEqual(['shop']);
    expect(idle.isSuspended('shop')).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(calls.suspend).toEqual(['shop']);
    idle.stop();
  });

  it('leaves a site that needs approval stopped, and stops waking it until the user starts it', async () => {
    const { idle, calls, state } = setup({ startable: false });
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 30_000);
    const before = calls.changed;

    await idle.wake('shop.localhost');

    expect(calls.start).toEqual(['shop']);
    expect(idle.wakes('shop')).toBe(false);
    expect(calls.changed).toBe(before + 1);
    await idle.wake('shop.localhost');
    expect(calls.start).toEqual(['shop']);

    state.running.add('shop');
    idle.started('shop');
    expect(idle.isSuspended('shop')).toBe(false);
    // Suspended again later, it wakes again: the refusal ended when the user started it.
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 30_000);
    expect(idle.wakes('shop')).toBe(true);
    idle.stop();
  });
});
