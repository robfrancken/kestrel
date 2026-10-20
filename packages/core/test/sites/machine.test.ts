import { describe, expect, it } from 'vitest';

import { afterExit, siteState, transition } from '#core/applets/sites/machine';

// Local sites design §5.3 and §5.4: the state machine and the crash policy, as pure functions.

describe('transition', () => {
  it('goes stopped → starting → running, and back through stopping on Stop', () => {
    expect(transition('stopped', 'start')).toBe('starting');
    expect(transition('starting', 'ready')).toBe('running');
    expect(transition('running', 'stop')).toBe('stopping');
    expect(transition('stopping', 'exit')).toBe('stopped');
  });

  it('restarts after an exit while it should run, and ends crashed when it gives up', () => {
    expect(transition('running', 'exit')).toBe('restarting');
    expect(transition('starting', 'exit')).toBe('restarting');
    expect(transition('restarting', 'start')).toBe('starting');
    expect(transition('restarting', 'giveUp')).toBe('crashed');
    expect(transition('crashed', 'start')).toBe('starting');
  });

  it('stops a restarting or crashed process at once, and ignores events that do not apply', () => {
    expect(transition('restarting', 'stop')).toBe('stopped');
    expect(transition('crashed', 'stop')).toBe('stopped');
    expect(transition('stopped', 'ready')).toBe('stopped');
    expect(transition('running', 'start')).toBe('running');
    expect(transition('stopped', 'stop')).toBe('stopped');
  });
});

describe('afterExit', () => {
  const now = 1_000_000;

  it('backs off 1 s, 2 s, 4 s, 8 s as exits pile up', () => {
    const delays: number[] = [];
    let exits: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const { recent, outcome } = afterExit(exits, now + i * 1000, true);
      exits = recent;
      if (outcome.kind === 'restart') delays.push(outcome.delayMs);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  it('gives up on the fifth exit within 2 minutes: a crash loop', () => {
    const exits = [now - 100_000, now - 60_000, now - 30_000, now - 1000];
    expect(afterExit(exits, now, true).outcome).toEqual({ kind: 'crashed', crashLoop: true });
  });

  it('forgets exits older than 2 minutes', () => {
    const exits = [now - 200_000, now - 150_000, now - 130_000, now - 1000];
    expect(afterExit(exits, now, true)).toEqual({
      recent: [now - 1000, now],
      outcome: { kind: 'restart', delayMs: 2000 },
    });
  });

  it('stays crashed without autoRestart', () => {
    expect(afterExit([], now, false).outcome).toEqual({ kind: 'crashed', crashLoop: false });
  });
});

describe('siteState', () => {
  it("is the enabled processes' common state, or partial", () => {
    expect(siteState([])).toBe('stopped');
    expect(
      siteState([
        { enabled: true, state: 'running' },
        { enabled: false, state: 'stopped' },
      ]),
    ).toBe('running');
    expect(
      siteState([
        { enabled: true, state: 'running' },
        { enabled: true, state: 'crashed' },
      ]),
    ).toBe('partial');
    expect(
      siteState([
        { enabled: true, state: 'stopped' },
        { enabled: false, state: 'running' },
      ]),
    ).toBe('partial');
  });
});
