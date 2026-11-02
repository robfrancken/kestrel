import { describe, expect, it } from 'vitest';

import { providerError } from '#core/ai/errors';

// A provider's 429 (WP 5.16 PR 3, review of #468 follow-up 2): `retry-after` gives `resetAt`, at most a day ahead, so
// a huge or unreadable value is still RATE_LIMITED rather than an error of its own.

const NOW = new Date('2026-11-02T10:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const rateLimited = (retryAfter: string | null) =>
  providerError(
    {
      host: 'api.example.com',
      status: 429,
      headers: new Headers(retryAfter === null ? {} : { 'retry-after': retryAfter }),
      body: null,
    },
    null,
    'm1',
    NOW,
  );

const resetAt = (retryAfter: string | null): string =>
  (rateLimited(retryAfter).data as { resetAt: string }).resetAt;

describe('retry-after', () => {
  it('reads seconds and an HTTP date', () => {
    expect(resetAt('30')).toBe('2026-11-02T10:00:30.000Z');
    expect(resetAt('Mon, 02 Nov 2026 10:05:00 GMT')).toBe('2026-11-02T10:05:00.000Z');
    expect(resetAt(null)).toBe(NOW.toISOString());
  });

  it.each(['1e20', '9'.repeat(400), 'Fri, 01 Jan 3000 00:00:00 GMT'])(
    'clamps %s to a day ahead, and stays RATE_LIMITED',
    (retryAfter) => {
      expect(rateLimited(retryAfter)).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
      expect(Date.parse(resetAt(retryAfter))).toBe(NOW.getTime() + DAY_MS);
    },
  );

  it('a date in the past, a negative or an unreadable value is now', () => {
    for (const retryAfter of [
      'Thu, 01 Jan 1970 00:00:00 GMT',
      '-5',
      'soon',
      'Sat, 01 Jan 275761 00:00:00 GMT',
    ])
      expect(resetAt(retryAfter), retryAfter).toBe(NOW.toISOString());
  });
});
