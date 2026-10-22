import { PIE_SLICES_MAX } from '../types';
import type { SeriesSymbol } from './styles';

// The marks as SVG path data (WP 5.15 plan §2.5): one path per series however many points it has. Points come as
// x0, y0, x1, y1, … in screen px; a missing value is NaN, and no path ever holds NaN or Infinity.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One bar: from `base` to `y`, `width` wide from `x`. */
export interface Bar {
  x: number;
  y: number;
  width: number;
  base: number;
}

export interface PieSlice {
  path: string;
  /** null for Other. */
  label: string | null;
  value: number;
  share: number;
  style: number | 'other';
  /** Radians, clockwise from 12 o'clock. */
  start: number;
  end: number;
  /** Where its outside label goes. */
  labelAt: { x: number; y: number; anchor: 'start' | 'end' };
}

/** A coordinate to 0.1 px, short. */
const n = (v: number): string => String(Math.round(v * 10) / 10);

const at = (points: Float64Array, i: number): number => points[i] ?? Number.NaN;

/** Each run of finite points, as `begin(x, y)` then `next(x, y)` for the rest. */
function eachRun(points: Float64Array, begin: (x: number, y: number) => void, next: (x: number, y: number) => void, end = (): void => undefined): void {
  let open = false;
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [at(points, i), at(points, i + 1)];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (open) end();
      open = false;
    } else if (open) next(x, y);
    else {
      begin(x, y);
      open = true;
    }
  }
  if (open) end();
}

export function linePath(points: Float64Array): string {
  const parts: string[] = [];
  eachRun(
    points,
    (x, y) => parts.push(`M${n(x)} ${n(y)}`),
    (x, y) => parts.push(`L${n(x)} ${n(y)}`),
  );
  return parts.join('');
}

/** Each run of points closed down to `baseline`. */
export function areaPath(points: Float64Array, baseline: number): string {
  if (!Number.isFinite(baseline)) return '';
  const parts: string[] = [];
  let lastX = 0;
  eachRun(
    points,
    (x, y) => {
      parts.push(`M${n(x)} ${n(baseline)}L${n(x)} ${n(y)}`);
      lastX = x;
    },
    (x, y) => {
      parts.push(`L${n(x)} ${n(y)}`);
      lastX = x;
    },
    () => parts.push(`L${n(lastX)} ${n(baseline)}Z`),
  );
  return parts.join('');
}

/**
 * Points in x order thinned to what a line can show: in each pixel column, the first, lowest, highest and last point,
 * in order (M4). A NaN point stays, so the line keeps its gap. The cursor still reads every point; this is drawing.
 */
export function perPixel(points: Float64Array): Float64Array {
  const out: number[] = [];
  let [column, first, low, high, last] = [Number.NaN, -1, -1, -1, -1];
  const flush = (): void => {
    if (first < 0) return;
    for (const i of [...new Set([first, low, high, last])].sort((a, b) => a - b)) out.push(at(points, i), at(points, i + 1));
    first = -1;
  };
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [at(points, i), at(points, i + 1)];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      flush();
      out.push(Number.NaN, Number.NaN);
      column = Number.NaN;
      continue;
    }
    const c = Math.floor(x);
    if (c !== column) {
      flush();
      [column, first, low, high, last] = [c, i, i, i, i];
      continue;
    }
    if (y < at(points, low + 1)) low = i;
    if (y > at(points, high + 1)) high = i;
    last = i;
  }
  flush();
  return Float64Array.from(out);
}

/** Scatter points thinned to one per pixel: the first that lands there. */
export function distinctPixels(points: Float64Array): Float64Array {
  const seen = new Set<number>();
  const out: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [at(points, i), at(points, i + 1)];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const key = Math.round(x) * 65_536 + Math.round(y);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(x, y);
  }
  return Float64Array.from(out);
}

/** Bars with only their data end rounded (by `radius`, at most half the width or the height); empty bars skipped. */
export function barPath(bars: readonly Bar[], radius: number): string {
  let d = '';
  for (const { x, y, width: w, base } of bars) {
    if (![x, y, w, base].every(Number.isFinite) || y === base || w <= 0) continue;
    const r = Math.min(radius, w / 2, Math.abs(y - base));
    const edge = y < base ? y + r : y - r;
    d += `M${n(x)} ${n(base)}V${n(edge)}Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)}H${n(x + w - r)}`;
    d += `Q${n(x + w)} ${n(y)} ${n(x + w)} ${n(edge)}V${n(base)}Z`;
  }
  return d;
}

/** A filled symbol `size` px across at each finite point. */
export function dotsPath(points: Float64Array, symbol: SeriesSymbol, size: number): string {
  const r = size / 2;
  const t = r / 3;
  let d = '';
  for (let i = 0; i + 1 < points.length; i += 2) {
    const [x, y] = [at(points, i), at(points, i + 1)];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (symbol === 'circle') d += `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0`;
      else if (symbol === 'square') d += `M${n(x - r)} ${n(y - r)}h${n(2 * r)}v${n(2 * r)}h${n(-2 * r)}Z`;
      else if (symbol === 'triangle') d += `M${n(x)} ${n(y - r)}L${n(x + r)} ${n(y + r)}H${n(x - r)}Z`;
      else if (symbol === 'diamond') d += `M${n(x)} ${n(y - r)}L${n(x + r)} ${n(y)}L${n(x)} ${n(y + r)}L${n(x - r)} ${n(y)}Z`;
      else
        d +=
          `M${n(x - t)} ${n(y - r)}h${n(2 * t)}v${n(r - t)}h${n(r - t)}v${n(2 * t)}h${n(t - r)}v${n(r - t)}` +
          `h${n(-2 * t)}v${n(t - r)}h${n(t - r)}v${n(-2 * t)}h${n(r - t)}Z`;
    }
  return d;
}

/** A series' marker as the legend shows it, in a 16 × 12 box. */
export const legendMarker = (symbol: SeriesSymbol): string => dotsPath(Float64Array.of(8, 6), symbol, 7);

/**
 * A pie of `values` (one per label), largest first clockwise from 12 o'clock: the PIE_SLICES_MAX largest, then one
 * Other slice for the rest and `other` (the core's folded rows). Zero, negative and missing values are left out and
 * counted in `excluded`.
 */
export function pieSlices(
  values: readonly (number | null)[],
  labels: readonly string[],
  other: number | null,
  box: Rect,
): { slices: PieSlice[]; excluded: number } {
  const entries = values.flatMap((value, i) => (value !== null && value > 0 ? [{ value, label: labels[i] ?? '' }] : []));
  const excluded = values.length - entries.length;
  entries.sort((a, b) => b.value - a.value);
  const kept: { value: number; label: string | null; style: number | 'other' }[] = entries
    .slice(0, PIE_SLICES_MAX)
    .map((e, i) => ({ ...e, style: i }));
  const rest = entries.slice(PIE_SLICES_MAX).reduce((sum, e) => sum + e.value, other !== null && other > 0 ? other : 0);
  if (rest > 0) kept.push({ value: rest, label: null, style: 'other' });
  const total = kept.reduce((sum, e) => sum + e.value, 0);
  const r = Math.min(box.width, box.height) / 2;
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const point = (angle: number, radius: number): [number, number] => [cx + radius * Math.sin(angle), cy - radius * Math.cos(angle)];
  let start = 0;
  const slices = kept.map(({ value, label, style }) => {
    const share = value / total;
    const end = start + share * 2 * Math.PI;
    const [x0, y0] = point(start, r);
    const [x1, y1] = point(end, r);
    const path =
      share >= 0.9999
        ? `M${n(cx - r)} ${n(cy)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`
        : `M${n(cx)} ${n(cy)}L${n(x0)} ${n(y0)}A${n(r)} ${n(r)} 0 ${end - start > Math.PI ? 1 : 0} 1 ${n(x1)} ${n(y1)}Z`;
    const mid = (start + end) / 2;
    const [lx, ly] = point(mid, r + 14);
    const slice: PieSlice = { path, label, value, share, style, start, end, labelAt: { x: lx, y: ly, anchor: Math.sin(mid) >= 0 ? 'start' : 'end' } };
    start = end;
    return slice;
  });
  return { slices, excluded };
}
