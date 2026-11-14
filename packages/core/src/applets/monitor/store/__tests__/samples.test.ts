import { describe, expect, it } from 'vitest';

import { useMonitorStore } from './fixture';

// Monitor applet design §4.12 (D7): raw samples, rollups over closed buckets, the series' tier, gaps and retention.

const T0 = Date.UTC(2026, 10, 14, 10, 0, 0) / 1000; // 10:00:00 UTC, on a 5-minute and an hour boundary
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

describe('monitor samples', () => {
  const f = useMonitorStore();

  it('rolls up closed 5-minute buckets only: min, average weighted by count, max', () => {
    // 10:00 to 10:09, a sample a minute: cpu 0, 10, …, 90.
    for (let minute = 0; minute < 10; minute++)
      f.store.writeSamples(T0 + minute * 60, [{ metric: 'cpu.busy', series: null, value: minute * 10 }]);
    f.store.rollup(T0 + 7 * 60); // 10:07: only 10:00–10:05 is closed
    // Ten raw points don't fit in two: the 5-minute tier does.
    let series = f.store.series({ metrics: ['cpu.busy'], from: T0, to: T0 + 600, maxPoints: 2 }, T0 + 7 * 60);
    expect(series.tier).toBe('5m');
    expect(series.series[0]?.points).toEqual([{ at: iso(T0), min: 0, avg: 20, max: 40 }]);

    // Again later: the next bucket, and the first isn't counted twice.
    f.store.rollup(T0 + 10 * 60);
    series = f.store.series({ metrics: ['cpu.busy'], from: T0, to: T0 + 3600, maxPoints: 12 }, T0 + 10 * 60);
    expect(series.tier).toBe('raw');
    series = f.store.series({ metrics: ['cpu.busy'], from: T0, to: T0 + 600, maxPoints: 2 }, T0 + 10 * 60);
    expect(series.series[0]?.points).toEqual([
      { at: iso(T0), min: 0, avg: 20, max: 40 },
      { at: iso(T0 + 300), min: 50, avg: 70, max: 90 },
    ]);
  });

  it('rolls 5-minute buckets into hours and days, weighting each by its samples', () => {
    // Two samples in the first 5 minutes of 10:00 (avg 10), one in 10:55 (40): the hour's average is 20, not 25.
    f.store.writeSamples(T0, [{ metric: 'mem.used', series: null, value: 0 }]);
    f.store.writeSamples(T0 + 60, [{ metric: 'mem.used', series: null, value: 20 }]);
    f.store.writeSamples(T0 + 55 * 60, [{ metric: 'mem.used', series: null, value: 40 }]);
    const nextDay = Date.UTC(2026, 10, 15, 0, 5, 0) / 1000;
    f.store.rollup(nextDay);
    const hours = f.store.series({ metrics: ['mem.used'], from: T0, to: T0 + 3600, maxPoints: 1 }, nextDay);
    expect(hours.tier).toBe('1h');
    expect(hours.series[0]?.points).toEqual([{ at: iso(T0), min: 0, avg: 20, max: 40 }]);
    const day = Date.UTC(2026, 10, 14) / 1000;
    const days = f.store.series(
      { metrics: ['mem.used'], from: day, to: day + 86_400 * 2, maxPoints: 1 },
      nextDay,
    );
    expect(days).toMatchObject({ tier: '1d', series: [{ points: [{ at: iso(day), avg: 20 }] }] });
  });

  it('keeps one series per mount, and names it', () => {
    f.store.writeSamples(T0, [
      { metric: 'disk.used', series: '/', value: 71 },
      { metric: 'disk.used', series: '/var', value: 40 },
      { metric: 'load.1', series: null, value: 0.3 },
    ]);
    const { series } = f.store.series(
      { metrics: ['disk.used', 'load.1'], from: T0, to: T0 + 60, maxPoints: 10 },
      T0 + 60,
    );
    expect(series.map((s) => [s.metric, s.series])).toEqual([
      ['disk.used', '/'],
      ['disk.used', '/var'],
      ['load.1', null],
    ]);
  });

  it('picks a coarser tier when the range starts past the raw samples’ 48 hours', () => {
    const now = T0 + 3 * 86_400;
    const from = now - 72 * 3600;
    expect(f.store.series({ metrics: ['cpu.busy'], from, to: now, maxPoints: 1000 }, now).tier).toBe('5m');
    expect(
      f.store.series({ metrics: ['cpu.busy'], from: now - 20 * 86_400, to: now, maxPoints: 1000 }, now).tier,
    ).toBe('1h');
    expect(
      f.store.series({ metrics: ['cpu.busy'], from: now - 300 * 86_400, to: now, maxPoints: 1000 }, now).tier,
    ).toBe('1d');
  });

  it('returns the gaps in the range with their reason, never points between them', () => {
    f.store.writeSamples(T0, [{ metric: 'cpu.busy', series: null, value: 5 }]);
    f.store.addGap(T0 + 60, T0 + 900, 'unreachable');
    f.store.addGap(T0 + 2000, T0 + 2000, 'notChecked'); // empty: not stored
    f.store.writeSamples(T0 + 960, [{ metric: 'cpu.busy', series: null, value: 7 }]);
    const series = f.store.series(
      { metrics: ['cpu.busy'], from: T0, to: T0 + 3600, maxPoints: 100 },
      T0 + 3600,
    );
    expect(series.gaps).toEqual([{ from: iso(T0 + 60), to: iso(T0 + 900), reason: 'unreachable' }]);
    expect(series.series[0]?.points.map((p) => p.avg)).toEqual([5, 7]);
  });

  it('backfills the watcher’s samples beside its own, rolls up again what was rolled, and drops the gap they fill', () => {
    // The app checked until 10:00, then its computer slept; the watcher took one at 10:05, 10:10, 10:15.
    f.store.writeSamples(T0, [{ metric: 'load.1', series: null, value: 1 }]);
    f.store.addGap(T0 + 60, T0 + 1000, 'notChecked');
    f.store.rollup(T0 + 3600);
    expect(f.store.latestSampleAt()).toBe(T0);
    const load = (at: number, value: number) => ({
      at,
      values: [{ metric: 'load.1' as const, series: null, value }],
    });
    f.store.backfillSamples([load(T0, 9), load(T0 + 300, 2), load(T0 + 600, 3), load(T0 + 900, 4)]);
    const series = f.store.series({ metrics: ['load.1'], from: T0, to: T0 + 1200, maxPoints: 4 }, T0 + 3600);
    // The app's own 10:00 stays; each 5-minute bucket already rolled holds the watcher's.
    expect(series.tier).toBe('raw');
    expect(series.series[0]?.points.map((p) => p.avg)).toEqual([1, 2, 3, 4]);
    expect(series.gaps).toEqual([]);
    // The hour, rolled before they came, is rolled again with them.
    const hour = f.store.series({ metrics: ['load.1'], from: T0, to: T0 + 3600, maxPoints: 1 }, T0 + 3600);
    expect(hour.tier).toBe('1h');
    expect(hour.series[0]?.points).toEqual([{ at: iso(T0), min: 1, avg: 2.5, max: 4 }]);
    expect(f.store.latestSampleAt()).toBe(T0 + 900);
  });

  it('gives one series’ raw values in a window, and a metric’s hourly points by series (WPs 16.22, 16.23)', () => {
    for (let minute = 0; minute < 3; minute++)
      f.store.writeSamples(T0 + minute * 60, [
        { metric: 'site.ms', series: 'shop.example.com/', value: 100 + minute },
        { metric: 'site.ms', series: 'blog.example.com/', value: 900 },
        { metric: 'disk.used', series: '/', value: 50 + minute },
        { metric: 'disk.used', series: '/srv', value: 10 },
      ]);
    expect(f.store.values('site.ms', 'shop.example.com/', T0 + 60, T0 + 180)).toEqual([101, 102]);
    expect(f.store.values('site.ms', 'other/', T0, T0 + 180)).toEqual([]);
    f.store.rollup(T0 + 2 * 3600);
    expect(f.store.rolled('1h', 'disk.used', T0, T0 + 3600)).toEqual(
      new Map([
        ['/', [{ at: T0, avg: 51 }]],
        ['/srv', [{ at: T0, avg: 10 }]],
      ]),
    );
  });

  it('keeps raw samples 48 hours and rollups 14, 90 and 400 days', () => {
    f.store.writeSamples(T0, [{ metric: 'cpu.busy', series: null, value: 5 }]);
    f.store.rollup(T0 + 2 * 86_400);
    const at = T0 + 2 * 86_400 + 1;
    f.store.sweepSamples(at);
    // The raw sample went (a range past 48 hours reads the 5-minute tier); its rollup stays.
    const after = f.store.series({ metrics: ['cpu.busy'], from: T0, to: T0 + 300, maxPoints: 1 }, at);
    expect(after).toMatchObject({ tier: '5m', series: [{ points: [{ at: iso(T0), avg: 5 }] }] });
    f.store.sweepSamples(at + 400 * 86_400);
    expect(
      f.store.series({ metrics: ['cpu.busy'], from: T0, to: T0 + 300, maxPoints: 1 }, at).series,
    ).toEqual([]);
  });
});
