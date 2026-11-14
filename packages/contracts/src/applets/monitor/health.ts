import { z } from 'zod';

import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.12 (WP 16.1): health samples and their rollups. A metric with more than one series (a disk
// per mount, a network interface, an access-log source) names the series; the others have none. A gap is stored as
// nothing and drawn as a break, never interpolated (MON-4).

export const MONITOR_METRICS = [
  'cpu.busy',
  'cpu.iowait',
  'cpu.steal',
  'load.1',
  'mem.used',
  'swap.used',
  'disk.used',
  'disk.inodes',
  'net.rx',
  'net.tx',
  'io.read',
  'io.write',
  'psi.cpu',
  'psi.memory',
  'psi.io',
  'procs',
  'http.requests',
  'http.4xx',
  'http.5xx',
  'http.p50',
  'http.p95',
  'log.errors',
  // Server observability (2.64.0): each site check's HTTP status (0: no answer) and response time in ms, the site's
  // name as the series.
  'site.status',
  'site.ms',
] as const;
export type MonitorMetric = (typeof MONITOR_METRICS)[number];
export const MonitorMetricSchema = z.enum(MONITOR_METRICS);

/** Storage tiers (D7): each sample for 48 h, then 5-minute, hourly and daily min, average and max. */
export const MONITOR_TIERS = ['raw', '5m', '1h', '1d'] as const;
export type MonitorTier = (typeof MONITOR_TIERS)[number];

/** Why a range has no samples: the app wasn't running or checking, or the server couldn't be reached. */
export const MONITOR_GAP_REASONS = ['notChecked', 'unreachable'] as const;
export type MonitorGapReason = (typeof MONITOR_GAP_REASONS)[number];

export const MONITOR_SERIES_METRICS_MAX = 12;
export const MONITOR_SERIES_POINTS_MAX = 1000;
/** Series one answer carries: the metrics asked for, each with its mounts, interfaces or sources. */
export const MONITOR_SERIES_MAX = 128;
export const MONITOR_GAPS_PER_SERIES_MAX = 1000;
/** Values one live sample carries. */
export const MONITOR_SAMPLE_VALUES_MAX = 256;

export interface MonitorPoint {
  at: string; // the bucket's start
  min: number;
  avg: number;
  max: number;
}

export interface MonitorSeries {
  serverId: string;
  tier: MonitorTier; // the finest tier whose points fit maxPoints
  from: string;
  to: string;
  series: { metric: MonitorMetric; series: string | null; points: MonitorPoint[] }[];
  gaps: { from: string; to: string; reason: MonitorGapReason }[];
}

export const MonitorPointSchema = z.object({
  at: MonitorTimeSchema,
  min: z.number(),
  avg: z.number(),
  max: z.number(),
});

export const MonitorSeriesSchema = z.object({
  serverId: MonitorIdSchema,
  tier: z.enum(MONITOR_TIERS),
  from: MonitorTimeSchema,
  to: MonitorTimeSchema,
  series: z
    .array(
      z.object({
        metric: MonitorMetricSchema,
        series: MonitorNameSchema.nullable(),
        points: z.array(MonitorPointSchema).max(MONITOR_SERIES_POINTS_MAX),
      }),
    )
    .max(MONITOR_SERIES_MAX),
  gaps: z
    .array(z.object({ from: MonitorTimeSchema, to: MonitorTimeSchema, reason: z.enum(MONITOR_GAP_REASONS) }))
    .max(MONITOR_GAPS_PER_SERIES_MAX),
});

/** One value of a live sample (`monitor.health.sample`). */
export interface MonitorSampleValue {
  metric: MonitorMetric;
  series: string | null;
  value: number;
}

export const MonitorSampleValueSchema = z.object({
  metric: MonitorMetricSchema,
  series: MonitorNameSchema.nullable(),
  value: z.number(),
});
