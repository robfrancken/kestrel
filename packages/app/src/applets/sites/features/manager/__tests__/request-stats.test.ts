import type { CapturedRequestSummary } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { errorsToday, perMinute, slowest, today, TREND_MINUTES } from '../composables/request-stats';

// Board OutSite v2: the Overview's request numbers, from the newest page of recorded requests.

const NOW = new Date(2026, 10, 13, 15, 0, 0);
let n = 0;
function request(over: Partial<CapturedRequestSummary> & { agoMs?: number } = {}): CapturedRequestSummary {
  const { agoMs = 1000, ...rest } = over;
  n++;
  return {
    requestId: `req_${n}`,
    siteId: 'shop',
    via: 'router',
    method: 'GET',
    path: '/',
    status: 200,
    startedAt: new Date(NOW.getTime() - agoMs).toISOString(),
    ms: 10,
    asset: false,
    app: false,
    counts: { queries: 0, slow: 0, logs: 0, errors: 0, mail: 0, jobs: 0 },
    ...rest,
  };
}

describe('perMinute', () => {
  it('counts the last minute, and one point a minute for the trend, oldest first', () => {
    const items = [
      request({ agoMs: 5_000 }),
      request({ agoMs: 59_000 }),
      request({ agoMs: 61_000 }),
      request({ agoMs: (TREND_MINUTES - 1) * 60_000 + 1 }),
      request({ agoMs: TREND_MINUTES * 60_000 + 1 }), // too old for the trend
      request({ agoMs: -5_000 }), // ahead of the clock
    ];
    const { count, trend } = perMinute(items, NOW.getTime());
    expect(count).toBe(2);
    expect(trend).toHaveLength(TREND_MINUTES);
    expect(trend.at(-1)).toBe(2);
    expect(trend.at(-2)).toBe(1);
    expect(trend[0]).toBe(1);
  });
});

describe('errorsToday', () => {
  // Hunt 7: the tile counts what the Requests tab's "Errors (400+)" filter shows, a 404 among them.
  it('counts the errors (400 and up) since midnight and names the most common one', () => {
    const items = [
      request({ status: 500, path: '/checkout' }),
      request({ status: 500, path: '/checkout' }),
      request({ status: 503, path: '/orders' }),
      request({ status: 404, path: '/missing' }),
      request({ status: 399, path: '/moved' }),
      request({ status: 500, path: '/checkout', agoMs: 16 * 3_600_000 }), // yesterday
      request({ status: null }),
    ];
    expect(errorsToday(items, NOW)).toEqual({ count: 4, top: { status: 500, path: '/checkout' } });
    expect(errorsToday([request()], NOW)).toEqual({ count: 0, top: null });
    // The list's path keeps its query (hunt 7); the most common error is named by the path alone.
    const asked = [
      request({ status: 404, path: '/orders?page=2' }),
      request({ status: 404, path: '/orders?page=3' }),
      request({ status: 500, path: '/checkout' }),
    ];
    expect(errorsToday(asked, NOW)).toEqual({ count: 3, top: { status: 404, path: '/orders' } });
  });
});

describe('slowest', () => {
  it('finds the slowest finished request, with its slow queries', () => {
    const items = [
      request({ ms: 40, path: '/' }),
      request({
        ms: 183.6,
        path: '/orders',
        counts: { queries: 9, slow: 2, logs: 0, errors: 0, mail: 0, jobs: 0 },
      }),
      request({ ms: null, path: '/pending' }),
    ];
    expect(slowest(items)).toEqual({ ms: 184, path: '/orders', slowQueries: 2 });
    expect(slowest([request({ ms: null })])).toBeNull();
  });
});

describe('today', () => {
  it('counts the requests since midnight, one point an hour so far', () => {
    const items = [
      request({ agoMs: 60_000 }), // 14:59
      request({ agoMs: 2 * 3_600_000 }), // 13:00
      request({ agoMs: 16 * 3_600_000 }), // yesterday
      request({ agoMs: -60_000 }), // ahead of the clock
    ];
    const { count, trend } = today(items, NOW);
    expect(count).toBe(2);
    expect(trend).toHaveLength(16);
    expect(trend[14]).toBe(1);
    expect(trend[13]).toBe(1);
  });
});
