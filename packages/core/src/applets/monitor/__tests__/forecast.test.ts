import { describe, expect, it } from 'vitest';

import { diskForecasts, fullInDays } from '../forecast';

// Server observability (WP 16.23): disk-full forecasts, a least-squares line over 7 days of hourly use. It needs 48
// hours, a rising line and a good fit (R² ≥ 0.6).

const NOW = Date.UTC(2026, 10, 14, 12) / 1000;
const HOUR = 3600;

/** Hourly points over `hours` up to now: `pct(hoursAgo)` each. */
const hours = (count: number, pct: (hoursAgo: number) => number) =>
  Array.from({ length: count }, (_, n) => ({ at: NOW - (count - n) * HOUR, avg: pct(count - n) }));

describe('disk-full forecasts', () => {
  it('gives the days until a steadily filling disk is full', () => {
    // 1% a day, at 80% now: 20 days.
    expect(
      fullInDays(
        hours(168, (ago) => 80 - ago / 24),
        NOW,
      ),
    ).toBe(20);
    // Already at 100%: none to go.
    expect(
      fullInDays(
        hours(72, (ago) => 101 - ago / 24),
        NOW,
      ),
    ).toBe(0);
  });

  it('gives none with under 48 hours, a flat or falling line, or a fit too loose to trust', () => {
    expect(
      fullInDays(
        hours(47, (ago) => 80 - ago / 24),
        NOW,
      ),
    ).toBeNull();
    expect(
      fullInDays(
        hours(168, () => 70),
        NOW,
      ),
    ).toBeNull();
    expect(
      fullInDays(
        hours(168, (ago) => 70 + ago / 24),
        NOW,
      ),
    ).toBeNull();
    // A sawtooth (logs filled, then rotated) barely rises: R² well under 0.6.
    expect(
      fullInDays(
        hours(168, (ago) => 50 + (ago % 24) - ago / 2000),
        NOW,
      ),
    ).toBeNull();
    // Points older than 7 days aren't counted.
    expect(fullInDays(hours(240, (ago) => 80 - ago / 24).slice(0, 72), NOW)).toBeNull();
  });

  it('forecasts each mount from the store’s hourly rollups', () => {
    const rolled = new Map([
      ['/', hours(96, (ago) => 90 - ago / 24)],
      ['/srv', hours(96, () => 40)],
    ]);
    const asked: unknown[] = [];
    const store = {
      rolled: (...args: unknown[]) => {
        asked.push(args);
        return rolled;
      },
    };
    expect(diskForecasts(store, NOW)).toEqual([{ mount: '/', days: 10 }]);
    expect(asked).toEqual([['1h', 'disk.used', NOW - 7 * 24 * HOUR, NOW + 1]]);
  });
});
