import { afterEach, beforeEach, expect, it } from 'vitest';

import type { ConnectParams, DriverSession } from '../types';
import { run, toNumber, type SuiteContext } from './context';
import { expectAbortToCancel, expectCancelWithinOneSecond } from './session-groups';

// The fetch group (suite principles §3.2, WP 5.7): with ConnectParams.fetch set, every HTTP request the driver makes
// goes through it. The group wraps the fixture's fetch in a counting one and watches the global fetch, so a request
// the driver sent itself shows up as a stray. A global fetch that the fixture's fetch makes is the driver's request
// passing through, not a stray: the watch tells them apart because a fetch reaches the network before its first
// await (the gate's fetch and a plain fetch both do), while the wrapped call is still on the stack.

type Fetch = NonNullable<ConnectParams['fetch']>;

export interface FetchWatch {
  /** The counting fetch to hand the driver; it calls the fixture's. */
  fetch: Fetch;
  /** How many requests went through `fetch`. */
  calls(): number;
  /** Global fetches made outside a call to `fetch`: requests the driver sent itself. They still go out. */
  stray(): number;
  /** Puts the global fetch back. */
  restore(): void;
}

export function watchFetch(base: Fetch): FetchWatch {
  // A plain wrapper, not vi.spyOn: spying on a global that is already a mock reuses that mock, and its original
  // would then be the spy itself.
  const original = globalThis.fetch;
  let depth = 0;
  let calls = 0;
  let stray = 0;
  globalThis.fetch = (input, init) => {
    if (depth === 0) stray++;
    return original(input, init);
  };
  return {
    fetch(url, init) {
      calls++;
      depth++;
      try {
        return base(url, init);
      } finally {
        depth--;
      }
    },
    calls: () => calls,
    stray: () => stray,
    restore() {
      globalThis.fetch = original;
    },
  };
}

export function fetchGroup(ctx: SuiteContext): void {
  const enabled = ctx.options.fetch === true;
  let watch: FetchWatch | null = null;

  beforeEach(() => {
    if (!enabled) return;
    const base = ctx.params().fetch;
    if (!base)
      throw new Error(
        'With `fetch: true`, the fixture’s paramsFor sets ConnectParams.fetch: the group wraps it.',
      );
    watch = watchFetch(base);
  });

  afterEach(() => {
    watch?.restore();
    watch = null;
  });

  const watched = (): FetchWatch => {
    if (!watch) throw new Error('The fetch group has no watch');
    return watch;
  };
  const connect = (): Promise<DriverSession> =>
    ctx.connect({ fetch: (url, init) => watched().fetch(url, init) });

  it.skipIf(!enabled)('opens a session through params.fetch, and the session works', async () => {
    const session = await connect();
    expect(watched().calls()).toBeGreaterThanOrEqual(1);
    const { rows } = await run(session, 'SELECT 1');
    expect(toNumber(rows[0]?.[0])).toBe(1);
    expect(watched().stray()).toBe(0);
  });

  it.skipIf(!enabled)('runs statements and introspection with no request of its own', async () => {
    const session = await connect();
    await run(session, 'SELECT 1');
    await session.introspector.objects(ctx.scope());
    const second = await connect();
    await run(second, 'SELECT 1');
    expect(watched().stray()).toBe(0);
  });

  it.skipIf(!enabled)('cancels with no request of its own, and the session still works', async () => {
    await expectCancelWithinOneSecond(ctx, await connect(), connect);
    expect(watched().stray()).toBe(0);
  });

  it.skipIf(!enabled)('makes no request of its own when an execute is aborted', async () => {
    await expectAbortToCancel(ctx, await connect());
    expect(watched().stray()).toBe(0);
  });
}
