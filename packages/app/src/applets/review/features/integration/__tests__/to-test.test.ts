import type { Account, PullsToTest } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { REFRESH_MS, useToTestStore } from '../stores/to-test';

// Review Phase 2 plan §3.8 (PR 12, REVIEW-16): Home's *Pull requests to test* reads review.pulls.toTest once the app
// has an account, and again on review.sessions.changed and accounts.changed, at most once a minute (GitHub's search
// allows 30 a minute, one per account each time). Without an account it never asks, and the section hides.

const ACCOUNT: Account = {
  id: 'acc_1',
  kind: 'github',
  host: 'github.com',
  login: 'ana',
  name: null,
  auth: 'app',
  state: 'ok',
  refreshExpiresAt: null,
  tokenExpiresAt: null,
  memoryOnly: false,
};

const ANSWER: PullsToTest = {
  items: [
    {
      repository: { host: 'github.com', owner: 'acme', name: 'shop' },
      number: 128,
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
      reason: 'requested',
      updatedAt: '2026-10-24T09:00:00Z',
      testedSha: null,
      headSha: 'a'.repeat(40),
    },
  ],
  truncated: false,
  unreachable: ['ghe.acme.dev'],
};

function stub(accounts: Account[]) {
  const handlers = new Map<string, () => void>();
  const toTest = vi.fn((): Promise<PullsToTest> => Promise.resolve(ANSWER));
  const list = vi.fn(() => Promise.resolve([...accounts]));
  const ctx = {
    core: {
      accounts: { list },
      review: { pulls: { toTest } },
      on: (event: string, handler: () => void) => {
        handlers.set(event, handler);
        return () => handlers.delete(event);
      },
    },
  } as unknown as FeatureContext;
  const emit = async (event: string) => {
    handlers.get(event)?.();
    await flushPromises();
  };
  return { ctx, toTest, list, emit, handlers };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Home’s pull requests to test', () => {
  it('reads the list once there is an account, with the hosts it couldn’t reach', async () => {
    const { ctx, toTest } = stub([ACCOUNT]);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    expect(toTest).toHaveBeenCalledTimes(1);
    expect(store.shown).toBe(true);
    expect(store.items.map((item) => item.number)).toEqual([128]);
    expect(store.unreachable).toEqual(['ghe.acme.dev']);
    expect(store.empty).toBe(false);
    stop();
  });

  it('never asks without an account, and hides', async () => {
    const { ctx, toTest, emit } = stub([]);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    await emit('review.sessions.changed');
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 2);
    expect(toTest).not.toHaveBeenCalled();
    expect(store.shown).toBe(false);
    stop();
  });

  it('reads again at most once a minute, however many changes arrive', async () => {
    const { ctx, toTest, emit } = stub([ACCOUNT]);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    expect(toTest).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    await emit('review.sessions.changed');
    await emit('review.sessions.changed');
    await emit('accounts.changed');
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 10_001);
    expect(toTest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(toTest).toHaveBeenCalledTimes(2);

    // Quiet for over a minute: the next change reads at once.
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 2);
    expect(toTest).toHaveBeenCalledTimes(2);
    await emit('review.sessions.changed');
    await vi.advanceTimersByTimeAsync(0);
    expect(toTest).toHaveBeenCalledTimes(3);
    stop();
  });

  it('follows the accounts at once: the last sign-out hides the section', async () => {
    const accounts = [ACCOUNT];
    const { ctx, emit } = stub(accounts);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    expect(store.shown).toBe(true);
    accounts.pop();
    await emit('accounts.changed');
    expect(store.shown).toBe(false);
    stop();
  });

  it('keeps what it had when a read fails', async () => {
    const { ctx, toTest, emit } = stub([ACCOUNT]);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    toTest.mockRejectedValueOnce(new Error('the core went away'));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await emit('review.sessions.changed');
    await vi.advanceTimersByTimeAsync(0);
    expect(toTest).toHaveBeenCalledTimes(2);
    expect(store.items.map((item) => item.number)).toEqual([128]);
    stop();
  });

  it('is empty with nothing to test and every host reached', async () => {
    const { ctx, toTest } = stub([ACCOUNT]);
    toTest.mockResolvedValueOnce({ items: [], truncated: false, unreachable: [] });
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    expect(store.shown).toBe(true);
    expect(store.empty).toBe(true);
    stop();
  });

  it('stops listening and reading when stopped', async () => {
    const { ctx, toTest, emit, handlers } = stub([ACCOUNT]);
    const store = useToTestStore();
    const stop = store.listen(ctx);
    await flushPromises();
    await emit('review.sessions.changed');
    stop();
    expect(handlers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 2);
    expect(toTest).toHaveBeenCalledTimes(1);
  });
});
