import {
  MONITOR_GAPS_PER_SERIES_MAX,
  MONITOR_SERIES_MAX,
  type MonitorGapReason,
  type MonitorMetric,
  type MonitorSampleValue,
  type MonitorSeries,
  type MonitorTier,
} from '@suite/contracts';
import type Database from 'better-sqlite3';

import { getMeta, setMeta } from './meta';

// Monitor applet design §4.12 (D7): health samples and their rollups. Raw samples are kept 48 hours; 5-minute, hourly
// and daily rollups (min, average weighted by n, max) 14, 90 and 400 days. Rollups run over closed buckets only, and
// incrementally: each tier remembers how far it is complete. A gap is stored as a range with its reason.

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

/** Each tier's bucket in seconds (raw: the sample's own time) and how long it is kept. */
export const TIERS: Readonly<Record<MonitorTier, { bucket: number; keep: number }>> = {
  raw: { bucket: 0, keep: 2 * DAY },
  '5m': { bucket: 5 * MINUTE, keep: 14 * DAY },
  '1h': { bucket: HOUR, keep: 90 * DAY },
  '1d': { bucket: DAY, keep: 400 * DAY },
};

/** Which tier each rollup reads. */
const ROLLUPS: readonly [from: MonitorTier, to: MonitorTier][] = [
  ['raw', '5m'],
  ['5m', '1h'],
  ['1h', '1d'],
];

export type SeriesQuery = { metrics: readonly MonitorMetric[]; from: number; to: number; maxPoints: number };

export interface SamplesStore {
  /** One raw sample of each value, at `at` (epoch seconds). */
  writeSamples(at: number, values: readonly MonitorSampleValue[]): void;
  /** Rolls up every bucket closed by `now` (epoch seconds) that isn't yet. */
  rollup(now: number): void;
  /** The finest tier whose points fit `maxPoints` and whose retention reaches `from`, and the gaps in the range. */
  series(query: SeriesQuery, now: number): Omit<MonitorSeries, 'serverId'>;
  addGap(from: number, to: number, reason: MonitorGapReason): void;
  /** Removes samples and gaps past their tier's age. */
  sweepSamples(now: number): void;
  /** When the newest sample was taken (epoch seconds), or null with none. */
  latestSampleAt(): number | null;
  /** One series' raw values taken in [from, to) (epoch seconds): a site check's times, for its p95. */
  values(metric: MonitorMetric, series: string | null, from: number, to: number): number[];
  /** A metric's points in a rolled-up tier in [from, to), by series ('' for none), oldest first: a disk's hours. */
  rolled(
    tier: Exclude<MonitorTier, 'raw'>,
    metric: MonitorMetric,
    from: number,
    to: number,
  ): Map<string, { at: number; avg: number }[]>;
  /**
   * The monitor watcher's samples, taken while the app was closed (§4.10, WP 16.20; epoch seconds, oldest first): kept
   * beside the app's own and never over one, the buckets already rolled up rolled again with them, and the "not
   * checked" gaps they fill dropped.
   */
  backfillSamples(points: readonly { at: number; values: readonly MonitorSampleValue[] }[]): void;
}

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

export function createSamplesStore(db: Database.Database): SamplesStore {
  const insert = db.prepare<[string, string, number, number, number, number]>(
    `INSERT OR REPLACE INTO samples (tier, metric, series, at, min, avg, max, n) VALUES ('raw', ?, ?, ?, ?, ?, ?, 1)`,
  );
  const oldest = db.prepare<[string], { at: number | null }>(
    'SELECT MIN(at) AS at FROM samples WHERE tier = ?',
  );
  // `%` works on integers, so a bucket stays an integer whatever type the bound size has.
  const roll = db.prepare<[string, number, string, number, number]>(
    `INSERT OR REPLACE INTO samples (tier, metric, series, at, min, avg, max, n)
     SELECT ?, metric, series, at - at % ? AS bucket, MIN(min), SUM(avg * n) / SUM(n), MAX(max), SUM(n)
     FROM samples WHERE tier = ? AND at >= ? AND at < ?
     GROUP BY metric, series, bucket`,
  );
  const gap = db.prepare<[number, number, string]>(
    'INSERT INTO gaps (from_at, to_at, reason) VALUES (?, ?, ?)',
  );
  const keep = db.prepare<[string, string, number, number, number, number]>(
    `INSERT OR IGNORE INTO samples (tier, metric, series, at, min, avg, max, n) VALUES ('raw', ?, ?, ?, ?, ?, ?, 1)`,
  );
  const latest = db.prepare<[], { at: number | null }>(
    "SELECT MAX(at) AS at FROM samples WHERE tier = 'raw'",
  );
  const rawValues = db.prepare<[string, string, number, number], { avg: number }>(
    "SELECT avg FROM samples WHERE tier = 'raw' AND metric = ? AND series = ? AND at >= ? AND at < ?",
  );
  const rolledPoints = db.prepare<
    [string, string, number, number],
    { series: string; at: number; avg: number }
  >(
    'SELECT series, at, avg FROM samples WHERE tier = ? AND metric = ? AND at >= ? AND at < ? ORDER BY series, at',
  );
  const filled = db.prepare<[number, number]>(
    "DELETE FROM gaps WHERE reason = 'notChecked' AND from_at >= ? AND to_at <= ?",
  );
  const gaps = db.prepare<
    [number, number, number],
    { from_at: number; to_at: number; reason: MonitorGapReason }
  >('SELECT from_at, to_at, reason FROM gaps WHERE to_at > ? AND from_at < ? ORDER BY from_at LIMIT ?');
  const sweep = db.prepare<[string, number]>('DELETE FROM samples WHERE tier = ? AND at < ?');
  const sweepGaps = db.prepare<[number]>('DELETE FROM gaps WHERE to_at < ?');

  /** The most points any one series has in the range, in the raw tier. */
  const rawCount = (metrics: readonly MonitorMetric[], from: number, to: number): number => {
    const marks = metrics.map(() => '?').join(', ');
    const row = db
      .prepare<(string | number)[], { most: number | null }>(
        `SELECT MAX(c) AS most FROM (SELECT COUNT(*) AS c FROM samples
         WHERE tier = 'raw' AND metric IN (${marks}) AND at >= ? AND at < ? GROUP BY metric, series)`,
      )
      .get(...metrics, from, to);
    return row?.most ?? 0;
  };

  const pickTier = (query: SeriesQuery, now: number): MonitorTier => {
    const reaches = (tier: MonitorTier): boolean => query.from >= now - TIERS[tier].keep;
    if (reaches('raw') && rawCount(query.metrics, query.from, query.to) <= query.maxPoints) return 'raw';
    for (const tier of ['5m', '1h', '1d'] as const)
      if (reaches(tier) && Math.ceil((query.to - query.from) / TIERS[tier].bucket) <= query.maxPoints)
        return tier;
    return '1d';
  };

  return {
    writeSamples(at, values) {
      const second = Math.trunc(at);
      for (const { metric, series, value } of values)
        insert.run(metric, series ?? '', second, value, value, value);
    },
    rollup(now) {
      for (const [from, to] of ROLLUPS) {
        const { bucket } = TIERS[to];
        const key = `rollup.${to}`;
        const start = Number(getMeta(db, key) ?? Math.floor((oldest.get(from)?.at ?? now) / bucket) * bucket);
        const end = Math.floor(now / bucket) * bucket;
        if (end <= start) continue;
        roll.run(to, bucket, from, start, end);
        setMeta(db, key, String(end));
      }
    },
    series(query, now) {
      const tier = pickTier(query, now);
      const marks = query.metrics.map(() => '?').join(', ');
      const rows = db
        .prepare<
          (string | number)[],
          { metric: MonitorMetric; series: string; at: number; min: number; avg: number; max: number }
        >(
          `SELECT metric, series, at, min, avg, max FROM samples
           WHERE tier = ? AND metric IN (${marks}) AND at >= ? AND at < ? ORDER BY metric, series, at`,
        )
        .all(tier, ...query.metrics, query.from, query.to);
      const bySeries = new Map<string, MonitorSeries['series'][number]>();
      for (const row of rows) {
        const id = `${row.metric}\u0000${row.series}`;
        let entry = bySeries.get(id);
        if (!entry) {
          if (bySeries.size >= MONITOR_SERIES_MAX) continue;
          entry = { metric: row.metric, series: row.series === '' ? null : row.series, points: [] };
          bySeries.set(id, entry);
        }
        entry.points.push({ at: iso(row.at), min: row.min, avg: row.avg, max: row.max });
      }
      // The newest points when a series has more than asked for (a raw tier with a short interval).
      for (const entry of bySeries.values()) entry.points = entry.points.slice(-query.maxPoints);
      return {
        tier,
        from: iso(query.from),
        to: iso(query.to),
        series: [...bySeries.values()],
        gaps: gaps
          .all(query.from, query.to, MONITOR_GAPS_PER_SERIES_MAX)
          .map((g) => ({ from: iso(g.from_at), to: iso(g.to_at), reason: g.reason })),
      };
    },
    addGap(from, to, reason) {
      if (to > from) gap.run(from, to, reason);
    },
    sweepSamples(now) {
      for (const [tier, { keep }] of Object.entries(TIERS)) sweep.run(tier, now - keep);
      sweepGaps.run(now - TIERS['1d'].keep);
    },
    latestSampleAt() {
      return latest.get()?.at ?? null;
    },
    values(metric, series, from, to) {
      return rawValues.all(metric, series ?? '', from, to).map((row) => row.avg);
    },
    rolled(tier, metric, from, to) {
      const bySeries = new Map<string, { at: number; avg: number }[]>();
      for (const { series, at, avg } of rolledPoints.all(tier, metric, from, to)) {
        const points = bySeries.get(series) ?? [];
        points.push({ at, avg });
        bySeries.set(series, points);
      }
      return bySeries;
    },
    backfillSamples(points) {
      const first = points[0]?.at;
      const last = points.at(-1)?.at;
      if (first === undefined || last === undefined) return;
      db.transaction(() => {
        for (const { at, values } of points)
          for (const { metric, series, value } of values)
            keep.run(metric, series ?? '', Math.trunc(at), value, value, value);
        // Rolled-up buckets they fall in are rolled again; the ones after roll as usual.
        for (const [from, to] of ROLLUPS) {
          const { bucket } = TIERS[to];
          const done = Number(getMeta(db, `rollup.${to}`) ?? 0);
          const start = Math.floor(first / bucket) * bucket;
          const end = Math.min(done, Math.ceil((last + 1) / bucket) * bucket);
          if (end > start) roll.run(to, bucket, from, start, end);
        }
        // The watcher samples every 5 minutes: a gap within that of its samples is filled.
        filled.run(first - 10 * MINUTE, last + 10 * MINUTE);
      })();
    },
  };
}
