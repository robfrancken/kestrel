import { suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { backoffDelay, retryWithBackoff } from '../src/tunnel/reconnect';

describe('backoffDelay', () => {
  it('doubles from 1 s to a 30 s cap', () => {
    const none = () => 0;
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((attempt) => backoffDelay(attempt, none))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });

  it('jitters down by up to 20 % and never above the cap', () => {
    expect(backoffDelay(1, () => 0.999_999)).toBeGreaterThanOrEqual(800);
    expect(backoffDelay(1, () => 0.5)).toBe(900);
    for (let i = 0; i < 100; i += 1) {
      const delay = backoffDelay(10);
      expect(delay).toBeGreaterThanOrEqual(24_000);
      expect(delay).toBeLessThanOrEqual(30_000);
    }
  });
});

describe('retryWithBackoff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits the backoff before each attempt until one succeeds', async () => {
    const retries: [number, number][] = [];
    const attempt = vi
      .fn<(n: number) => Promise<string>>()
      .mockRejectedValueOnce(suiteError('SSH_CONNECT_FAILED', 'down', { retryable: true }))
      .mockRejectedValueOnce(suiteError('SSH_CONNECT_FAILED', 'down', { retryable: true }))
      .mockResolvedValueOnce('chain');
    const result = retryWithBackoff(attempt, {
      signal: new AbortController().signal,
      random: () => 0,
      onRetry: (n, delay) => retries.push([n, delay]),
    });

    await vi.advanceTimersByTimeAsync(999);
    expect(attempt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempt).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(result).resolves.toBe('chain');
    expect(retries).toEqual([
      [1, 1_000],
      [2, 2_000],
      [3, 4_000],
    ]);
  });

  it('stops at an error that retrying cannot fix', async () => {
    const attempt = vi
      .fn<(n: number) => Promise<string>>()
      .mockRejectedValue(suiteError('SSH_AUTH_FAILED', 'no'));
    const result = retryWithBackoff(attempt, { signal: new AbortController().signal, random: () => 0 });
    const settled = expect(result).rejects.toMatchObject({ code: 'SSH_AUTH_FAILED' });
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('keeps retrying connection failures without limit', async () => {
    const attempt = vi
      .fn<(n: number) => Promise<string>>()
      .mockRejectedValue(suiteError('SSH_CONNECT_FAILED', 'down', { retryable: true }));
    void retryWithBackoff(attempt, { signal: new AbortController().signal, random: () => 0 }).catch(
      () => undefined,
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // 1+2+4+8+16 s, then every 30 s: 5 + (600 - 31) / 30 ≈ 23 attempts in ten minutes.
    expect(attempt.mock.calls.length).toBeGreaterThan(20);
  });

  it('stops waiting when aborted', async () => {
    const controller = new AbortController();
    const attempt = vi.fn<(n: number) => Promise<string>>();
    const result = retryWithBackoff(attempt, { signal: controller.signal, random: () => 0 });
    const settled = expect(result).rejects.toMatchObject({ code: 'CANCELLED' });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await settled;
    expect(attempt).not.toHaveBeenCalled();
  });
});
