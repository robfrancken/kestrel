// The chart's scales and ticks (WP 5.15 plan §2.5). Times are UTC milliseconds of their wall-clock text, so time
// ticks align in UTC.

export type TimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Day steps count from a Monday, so 7-day ticks fall on Mondays. */
const MONDAY = Date.UTC(1970, 0, 5);
const MONTH = 30.44 * DAY;

/** Fixed steps, smallest first; months and years follow. */
const STEPS: readonly [number, TimeUnit][] = [
  [SECOND, 'second'],
  [5 * SECOND, 'second'],
  [15 * SECOND, 'second'],
  [30 * SECOND, 'second'],
  [MINUTE, 'minute'],
  [5 * MINUTE, 'minute'],
  [15 * MINUTE, 'minute'],
  [30 * MINUTE, 'minute'],
  [HOUR, 'hour'],
  [3 * HOUR, 'hour'],
  [6 * HOUR, 'hour'],
  [12 * HOUR, 'hour'],
  [DAY, 'day'],
  [2 * DAY, 'day'],
  [7 * DAY, 'day'],
];
const MONTH_STEPS = [1, 3, 6] as const;

/** 1, 2 or 5 times a power of ten, near `raw` (Heckbert's nice numbers). */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * power;
}

/** Ticks at a nice step covering [min, max], about `count` of them; one tick for one value. */
export function niceTicks(min: number, max: number, count: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const step = niceStep((max - min) / Math.max(1, count));
  const [start, end] = [Math.floor(min / step), Math.ceil(max / step)];
  // toPrecision drops the float noise of start + i steps (0.30000000000000004) at any magnitude.
  return Array.from({ length: end - start + 1 }, (_, i) => Number(((start + i) * step).toPrecision(12)));
}

/** The first of the month (0–11) of `year`, for any year (Date.UTC reads 0–99 as 1900–1999). */
function monthStart(year: number, month: number): number {
  const date = new Date(Date.UTC(2000, month, 1));
  date.setUTCFullYear(year);
  return date.getTime();
}

/** Time ticks over [min, max] at the first step that gives at most `count`, and the unit their labels show. */
export function timeTicks(min: number, max: number, count: number): { at: number[]; unit: TimeUnit } {
  if (min === max) return { at: [min], unit: min % DAY === 0 ? 'day' : min % MINUTE === 0 ? 'minute' : 'second' };
  const span = max - min;
  const at: number[] = [];
  for (const [step, unit] of STEPS) {
    if (span / step > count) continue;
    const base = step >= DAY ? MONDAY : 0;
    for (let t = base + Math.ceil((min - base) / step) * step; t <= max; t += step) at.push(t);
    return { at, unit };
  }
  const start = new Date(min);
  for (const months of MONTH_STEPS) {
    if (span / (months * MONTH) > count) continue;
    let index = start.getUTCFullYear() * 12 + start.getUTCMonth();
    if (monthStart(start.getUTCFullYear(), start.getUTCMonth()) < min) index += 1;
    for (index = Math.ceil(index / months) * months; ; index += months) {
      const t = monthStart(Math.floor(index / 12), index % 12);
      if (t > max) break;
      at.push(t);
    }
    return { at, unit: 'month' };
  }
  const step = Math.max(1, niceStep(span / (365.25 * DAY) / count));
  let year = Math.ceil(start.getUTCFullYear() / step) * step;
  if (monthStart(year, 0) < min) year += step;
  for (; monthStart(year, 0) <= max; year += step) at.push(monthStart(year, 0));
  return { at, unit: 'year' };
}

/** Maps `domain` onto `range` linearly; a one-value domain maps to the middle of the range. */
export function linearScale(domain: readonly [number, number], range: readonly [number, number]): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  if (d0 === d1) return () => (r0 + r1) / 2;
  const k = (r1 - r0) / (d1 - d0);
  return (v) => r0 + (v - d0) * k;
}

/** `count` equal bands over `range`: each one's centre, and its width less `padding` (a share of the band). */
export function bandScale(
  count: number,
  range: readonly [number, number],
  padding: number,
): { at(i: number): number; width: number; step: number } {
  const [r0, r1] = range;
  const step = (r1 - r0) / Math.max(1, count);
  return { at: (i) => r0 + step * (i + 0.5), width: step * (1 - padding), step };
}
