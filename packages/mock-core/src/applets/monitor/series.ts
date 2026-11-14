import {
  suiteError,
  type MonitorMetric,
  type MonitorPoint,
  type MonitorSampleValue,
  type MonitorSeries,
  type MonitorTier,
} from '@suite/contracts';

import { hashString } from '#mock-core/runtime/random';
import type { Machine } from './machines';
import type { Watched, WatchedGap } from './store';

// Health over time in the monitor mock (monitor applet design §4.12, MON-4): every value is a function of the
// machine, the metric, its series and the time, so a range reads the same each time it is asked for and a live sample
// continues the line. A day's rhythm (busiest in the afternoon) and a little noise; no point inside a gap or before
// the server was watched, and a gap is a break, never interpolated.

/** Each tier's step, finest first; raw samples are kept 48 hours (D7). */
const TIERS: readonly { tier: MonitorTier; ms: number }[] = [
  { tier: 'raw', ms: 60_000 },
  { tier: '5m', ms: 5 * 60_000 },
  { tier: '1h', ms: 60 * 60_000 },
  { tier: '1d', ms: 24 * 60 * 60_000 },
];
const RAW_KEPT_MS = 48 * 60 * 60_000;

/** Metrics bounded by 100: percentages. */
const PERCENT = new Set<MonitorMetric>([
  'cpu.busy',
  'cpu.iowait',
  'cpu.steal',
  'mem.used',
  'swap.used',
  'disk.used',
  'disk.inodes',
  'psi.cpu',
  'psi.memory',
  'psi.io',
]);
/** Metrics that barely move: disks fill slowly and don't follow the day. */
const STEADY = new Set<MonitorMetric>(['disk.used', 'disk.inodes', 'swap.used', 'procs']);

/** The series a metric has on this machine: its mounts, interfaces or devices; null for a metric with one. */
export function seriesOf(machine: Machine, metric: MonitorMetric): (string | null)[] {
  if (metric === 'disk.used' || metric === 'disk.inodes') return machine.disks.map((disk) => disk.mount);
  if (metric === 'net.rx' || metric === 'net.tx') return machine.interfaces;
  if (metric === 'io.read' || metric === 'io.write') return machine.devices;
  return [null];
}

/** The value of one series at `at` (ms). Deterministic: the same arguments give the same value. */
export function valueAt(machine: Machine, metric: MonitorMetric, series: string | null, at: number): number {
  const base = baseOf(machine, metric, series);
  if (base === undefined) return 0;
  const minute = Math.floor(at / 60_000);
  const noise = (hashString(`${machine.key}|${metric}|${series ?? ''}|${minute}`) / 0xffffffff - 0.5) * 0.3;
  if (STEADY.has(metric)) return round(metric, base * (1 + noise * 0.05));
  const hour = new Date(at).getUTCHours() + new Date(at).getUTCMinutes() / 60;
  const day = Math.sin(((hour - 9) / 24) * 2 * Math.PI) * 0.35;
  return round(metric, Math.max(0, base * (1 + day + noise)));
}

function baseOf(machine: Machine, metric: MonitorMetric, series: string | null): number | undefined {
  if ((metric === 'disk.used' || metric === 'disk.inodes') && series !== null) {
    const disk = machine.disks.find((d) => d.mount === series);
    if (!disk) return undefined;
    return metric === 'disk.used' ? (disk.usedBytes / disk.sizeBytes) * 100 : (disk.inodesPct ?? 0);
  }
  return machine.base[metric];
}

function round(metric: MonitorMetric, value: number): number {
  const bounded = PERCENT.has(metric) ? Math.min(100, value) : value;
  return Math.round(bounded * 100) / 100;
}

/** Whether [from, to) overlaps a gap, or comes before the data. */
const missing = (watched: Watched, from: number, to: number): boolean =>
  from < watched.dataSince || watched.gaps.some((gap) => from < gap.to && to > gap.from);

/** monitor.health.series: the finest tier whose points fit `maxPoints` (§4.12), up to now. */
export function healthSeries(
  watched: Watched,
  params: { metrics: MonitorMetric[]; from: string; to: string; maxPoints: number },
  now: number,
): MonitorSeries {
  const from = Date.parse(params.from);
  const to = Math.min(Date.parse(params.to), now);
  if (Number.isNaN(from) || Number.isNaN(Date.parse(params.to)) || from >= Date.parse(params.to))
    throw suiteError('INVALID_INPUT', 'The range must start before it ends', {
      data: { reason: 'invalidRange' },
    });
  const span = Math.max(0, to - from);
  const fits = TIERS.find(
    ({ tier, ms }) => (tier !== 'raw' || from >= now - RAW_KEPT_MS) && span / ms <= params.maxPoints,
  );
  const { tier, ms } = fits ?? TIERS[TIERS.length - 1]!;
  // A range too long even for days keeps its newest maxPoints.
  const first = Math.max(Math.floor(from / ms) * ms, Math.floor(to / ms) * ms - (params.maxPoints - 1) * ms);
  const machine = watched.read === null ? null : watched.machine;
  const series: MonitorSeries['series'] = [];
  for (const metric of [...new Set(params.metrics)]) {
    if (machine === null || machine.base[metric] === undefined) continue;
    for (const name of seriesOf(machine, metric)) {
      const points: MonitorPoint[] = [];
      for (let at = first; at < to; at += ms) {
        if (missing(watched, at, at + ms)) continue;
        points.push(point(machine, metric, name, at, ms));
      }
      series.push({ metric, series: name, points });
    }
  }
  const gaps = watched.gaps
    .filter((gap) => gap.from < to && gap.to > from)
    .map((gap) => ({
      from: iso(Math.max(gap.from, from)),
      to: iso(Math.min(gap.to, to)),
      reason: gap.reason,
    }));
  return { serverId: watched.serverId, tier, from: iso(from), to: iso(to), series, gaps };
}

/** One bucket: its middle's value as the average, and a spread around it as the core's rollups keep. */
function point(
  machine: Machine,
  metric: MonitorMetric,
  series: string | null,
  at: number,
  ms: number,
): MonitorPoint {
  const avg = valueAt(machine, metric, series, at + ms / 2);
  if (ms === TIERS[0]!.ms) return { at: iso(at), min: avg, avg, max: avg };
  const low = valueAt(machine, metric, series, at);
  const high = valueAt(machine, metric, series, at + ms - 60_000);
  const spread = STEADY.has(metric) ? 0 : avg * 0.25;
  return {
    at: iso(at),
    min: round(metric, Math.max(0, Math.min(low, high, avg - spread))),
    avg,
    max: round(metric, Math.max(low, high, avg + spread)),
  };
}

/** A live sample (`monitor.health.sample`): every series of every metric the machine reads, at `at`. */
export function sampleAt(machine: Machine, at: number): MonitorSampleValue[] {
  const values: MonitorSampleValue[] = [];
  for (const metric of Object.keys(machine.base) as MonitorMetric[])
    for (const series of seriesOf(machine, metric))
      values.push({ metric, series, value: valueAt(machine, metric, series, at) });
  return values;
}

/** The overview's latest numbers at `at`. */
export function latestAt(machine: Machine, at: number) {
  const disks = machine.disks.map((disk) => valueAt(machine, 'disk.used', disk.mount, at));
  return {
    cpuPct: valueAt(machine, 'cpu.busy', null, at),
    memPct: valueAt(machine, 'mem.used', null, at),
    diskPctMax: disks.length === 0 ? null : Math.max(...disks),
    load1: valueAt(machine, 'load.1', null, at),
  };
}

/** The gaps a machine's history has: the hours the app was closed last night, and the times it couldn't be reached. */
export function gapsOf(machine: Machine, now: number): WatchedGap[] {
  const minutes = (n: number): number => now - n * 60_000;
  return [
    { from: minutes(22 * 60), to: minutes(15 * 60), reason: 'notChecked' as const },
    ...machine.unreachable.map(({ from, to }) => ({
      from: minutes(from),
      to: minutes(to),
      reason: 'unreachable' as const,
    })),
  ].sort((a, b) => a.from - b.from);
}

/** A time in ms as the contract writes it. */
export const iso = (ms: number): string => new Date(ms).toISOString();
