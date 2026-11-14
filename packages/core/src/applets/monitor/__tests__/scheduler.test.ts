import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createScheduler, type CheckKind, type CheckOutcome, type Scheduler } from '../scheduler';

// Monitor applet design §4.3: cadences, focus, no overlap, concurrency, backoff, stopping without a window, live
// logs and resume, on a fake clock. random() is 0.5, so a jittered wait is exactly its interval.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

interface Call {
  serverId: string;
  kinds: CheckKind[];
  shown: boolean;
  at: number;
}

describe('monitor scheduler', () => {
  let calls: Call[];
  let outcome: (call: Call) => CheckOutcome | Promise<CheckOutcome>;
  let settings: { focusedSeconds: number; backgroundMinutes: number; concurrency: number };
  let resumed: [number, number][];
  let scheduler: Scheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    calls = [];
    resumed = [];
    outcome = () => 'ok';
    settings = { focusedSeconds: 60, backgroundMinutes: 5, concurrency: 4 };
    scheduler = createScheduler({
      now: () => Date.now(),
      random: () => 0.5,
      settings: () => settings,
      run: (serverId, kinds, shown) => {
        const call = { serverId, kinds, shown, at: Date.now() - T0 };
        calls.push(call);
        return Promise.resolve(outcome(call));
      },
      resumed: (from, to) => resumed.push([from - T0, to - T0]),
    });
  });
  afterEach(() => {
    scheduler.close();
    vi.useRealTimers();
  });

  const kindsAt = (serverId = 's1') =>
    calls.filter((c) => c.serverId === serverId).map((c) => [c.at, c.kinds]);

  it('runs every kind soon after a Server is added, then the cycle every background interval', async () => {
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(16 * MINUTE);
    // The first of each is spread by 5% of its interval (random 0.5 × 10%): the cycle at 15 s.
    expect(kindsAt()[0]).toEqual([15 * SECOND, ['cycle']]);
    const cycles = calls.filter((c) => c.kinds.includes('cycle')).map((c) => c.at);
    expect(cycles).toEqual([
      15 * SECOND,
      15 * SECOND + 5 * MINUTE,
      15 * SECOND + 10 * MINUTE,
      15 * SECOND + 15 * MINUTE,
    ]);
    expect(calls.every((c) => !c.shown)).toBe(true);
  });

  it('brings the cycle forward when a window shows the Server, then runs it every focusedSeconds', async () => {
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    calls = [];
    scheduler.focus('s1', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([expect.objectContaining({ kinds: ['cycle'], shown: true })]);
    await vi.advanceTimersByTimeAsync(2 * MINUTE + 1);
    expect(calls.filter((c) => c.kinds.includes('cycle'))).toHaveLength(3);
    // Two windows, one closes: still shown.
    scheduler.focus('s1', true);
    scheduler.focus('s1', false);
    calls = [];
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(calls).toHaveLength(1);
    // The last one closes: the background cadence, from the last cycle.
    scheduler.focus('s1', false);
    calls = [];
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(calls.map((c) => c.kinds)).toEqual([['cycle']]);
  });

  it('never runs two checks of a Server at once', async () => {
    let finish: (value: CheckOutcome) => void = () => undefined;
    outcome = () => new Promise<CheckOutcome>((resolve) => (finish = resolve));
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(calls).toHaveLength(1);
    scheduler.runNow('s1', ['cycle']);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(calls).toHaveLength(1);
    finish('ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.kinds).toContain('cycle');
    expect(calls[1]?.shown).toBe(true);
  });

  it('checks at most `concurrency` Servers at once in the background, a shown one going first', async () => {
    settings.concurrency = 2;
    const finishes: ((value: CheckOutcome) => void)[] = [];
    outcome = () => new Promise<CheckOutcome>((resolve) => finishes.push(resolve));
    for (const id of ['s1', 's2', 's3']) scheduler.add(id);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(calls.map((c) => c.serverId)).toEqual(['s1', 's2']);
    scheduler.focus('s3', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.serverId)).toEqual(['s1', 's2', 's3']);
    finishes[0]?.('ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(3);
  });

  it('backs off after failures: interval × 2ⁿ, at most an hour', async () => {
    outcome = (call) => (call.kinds.includes('cycle') ? 'failed' : 'ok');
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE);
    const cycles = calls.filter((c) => c.kinds.includes('cycle')).map((c) => c.at);
    const waits = cycles.slice(1).map((at, i) => (at - (cycles[i] ?? 0)) / MINUTE);
    expect(waits.slice(0, 4)).toEqual([10, 20, 40, 60]);
  });

  it('stops background checks after a check that would prompt, until a window shows the Server or asks', async () => {
    outcome = () => 'stopped';
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(scheduler.stopped('s1')).toBe(true);
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(calls).toHaveLength(before);
    outcome = () => 'ok';
    scheduler.runNow('s1', ['cycle']);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toMatchObject({ kinds: ['cycle'], shown: true });
    expect(scheduler.stopped('s1')).toBe(false);
  });

  it('reads logs every 5 seconds while a window follows them', async () => {
    scheduler.add('s1');
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    calls = [];
    scheduler.live('s1', true);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(calls.filter((c) => c.kinds.includes('logs')).length).toBe(5);
    scheduler.live('s1', false);
    calls = [];
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(calls).toEqual([]);
  });

  it('counts a timer three intervals late as a resume: reports the gap and spreads one cycle per Server', async () => {
    scheduler.add('s1');
    scheduler.add('s2');
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    calls = [];
    // Asleep for an hour: the clock jumps, then the overdue timer fires.
    vi.setSystemTime(Date.now() + 60 * MINUTE);
    // The overdue timer fires within 5 minutes; the cycles follow within the 60 s spread.
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(resumed).toHaveLength(1);
    expect(
      calls
        .filter((c) => c.kinds.includes('cycle'))
        .map((c) => c.serverId)
        .sort(),
    ).toEqual(['s1', 's2']);
  });

  it('stops a removed Server, and everything on close', async () => {
    scheduler.add('s1');
    scheduler.remove('s1');
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(calls).toEqual([]);
    scheduler.add('s2');
    scheduler.close();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(calls).toEqual([]);
  });
});
