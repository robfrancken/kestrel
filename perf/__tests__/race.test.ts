import { describe, expect, it } from 'vitest';

import { firstSettled } from '../race.ts';

describe('firstSettled', () => {
  it('resolves with the first waiter to resolve', async () => {
    expect(await firstSettled([new Promise(() => undefined), Promise.resolve('grid')])).toBe('grid');
  });

  it('leaves no unhandled rejection when a losing waiter rejects later', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLoser: (error: Error) => void = () => undefined;
      const loser = new Promise<string>((_, reject) => (rejectLoser = reject));
      expect(await firstSettled([Promise.resolve('grid'), loser])).toBe('grid');
      rejectLoser(new Error('Target page closed'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('rejects when every waiter rejects', async () => {
    await expect(
      firstSettled([Promise.reject(new Error('a')), Promise.reject(new Error('b'))]),
    ).rejects.toThrow();
  });
});
