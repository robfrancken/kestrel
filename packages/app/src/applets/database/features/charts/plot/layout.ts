import type { ChartData, ChartSpec } from '@suite/contracts';

import { visibleControls } from '#app/shared/controls';
import { clipLabel, tickText, timeText, valueText } from './format';
import {
  areaPath,
  barPath,
  distinctPixels,
  dotsPath,
  linePath,
  perPixel,
  pieSlices,
  type Bar,
  type PieSlice,
  type Rect,
} from './marks';
import { cursorPositions } from './positions';
import { bandScale, linearScale, niceTicks, timeTicks, type TimeUnit } from './scale';
import { SERIES_STYLES } from './styles';

// The plot (WP 5.15 plan §2.5): one pure model of the chart, from the core's points and the box to draw in, which the
// screen and the SVG export both draw. Every label in it is safe to show as text (control characters as escapes);
// whoever writes it into markup still escapes it. Sizes are computed from character counts, never measured.

export interface PlotInput {
  spec: ChartSpec;
  data: ChartData;
  labels: {
    /** The x axis's title: the column, or the row number. */
    x: string;
    /** One per series, e.g. "sum of total". */
    series: readonly string[];
    other: string;
    null: string;
    row(n: number): string;
  };
  size: { width: number; height: number };
  locale: string;
}

export interface Axis {
  ticks: { at: number; label: string }[];
  title: string;
}

export interface PlotSeries {
  /** Index into SERIES_STYLES. */
  style: number;
  label: string;
  line: string | null;
  area: string | null;
  bars: string | null;
  dots: string | null;
  /** The bars' geometry ([] unless the chart is a bar chart). */
  rects: Bar[];
}

/** A stop for the keyboard cursor and the tooltip: an x position and every series' value there. */
export interface CursorPosition {
  x: number;
  /** The x as the tooltip and the data table write it. */
  label: string;
  values: (number | null)[];
  /** Each series' value in screen px. */
  ys: (number | null)[];
}

export interface Plot {
  type: ChartSpec['type'];
  width: number;
  height: number;
  frame: Rect;
  xAxis: Axis | null;
  yAxis: Axis | null;
  /** y of 0 for bars and areas. */
  baseline: number | null;
  series: PlotSeries[];
  slices: PieSlice[];
  /** Pie values left out: zero, negative or missing. */
  excluded: number;
  legend: { label: string; style: number | 'other' }[];
  directLabels: { x: number; y: number; label: string; style: number }[];
  /** The cursor positions' screen x: in x order, except a pie's (by slice). */
  positionXs: Float64Array;
  /** Cursor position `k`, made when asked: a chart can have 50,000, and only one shows at a time. */
  position(k: number): CursorPosition;
}

/** Geist Mono at 12 px is about this wide per character. */
const CHAR = 7.2;
const LABEL_MAX = 24;
const MARGIN = { top: 12, right: 16, bottom: 40 };
const BAR_GAP = 2;
const BAR_RADIUS = 4;
const DOTS_MAX_LARGE = 2_000;
const MARKERS_MAX = 50;
const DIRECT_LABEL_GAP = 14;

const DAY = 86_400_000;
/** What `position` answers for an index past the end. */
const NOWHERE: CursorPosition = { x: Number.NaN, label: '', values: [], ys: [] };
const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

export function layoutPlot(input: PlotInput): Plot {
  const { spec, data, labels, size, locale } = input;
  const count = spec.series.length;
  const seriesLabels = spec.series.map((_, i) => clipLabel(labels.series[i] ?? '', LABEL_MAX));
  const legend = count >= 2 ? seriesLabels.map((label, style) => ({ label, style })) : [];
  const empty = { width: size.width, height: size.height, xAxis: null, yAxis: null, baseline: null, series: [], slices: [] };
  const categoryText = (c: string | null): string => visibleControls(c ?? labels.null);

  if (spec.type === 'pie') {
    const side = Math.max(0, Math.min(size.width, size.height) - 2 * 48);
    const frame = { x: (size.width - side) / 2, y: (size.height - side) / 2, width: side, height: side };
    const names = data.categories.map(categoryText);
    const { slices, excluded } = pieSlices(data.series[0]?.ys ?? [], names, data.other?.ys[0] ?? null, frame);
    const named = slices.map((s) => ({ ...s, label: s.label ?? labels.other }));
    return {
      ...empty,
      type: 'pie',
      frame,
      slices: named,
      excluded,
      legend: named.map((s) => ({ label: clipLabel(s.label ?? '', LABEL_MAX), style: s.style })),
      directLabels: [],
      positionXs: Float64Array.from(named, (s) => s.labelAt.x),
      position: (k) => {
        const slice = named[k];
        return slice
          ? { x: slice.labelAt.x, label: slice.label ?? '', values: [slice.value], ys: [slice.labelAt.y] }
          : NOWHERE;
      },
    };
  }

  const onCategories = data.axis === 'category';
  const withOther = onCategories && spec.type === 'bar' && data.other !== null;
  const valuesAt = (k: number): (number | null)[] =>
    data.series.map((s, i) => (k < data.categories.length ? (s.ys[k] ?? null) : (data.other?.ys[i] ?? null)));

  // y: one axis for every series; bars and areas stand on 0.
  let [lo, hi] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const ys of [...data.series.map((s) => s.ys), withOther ? (data.other?.ys ?? []) : []])
    for (const v of ys) if (finite(v)) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  if (lo > hi) [lo, hi] = [0, 1];
  if (spec.type === 'bar' || spec.type === 'area') [lo, hi] = [Math.min(lo, 0), Math.max(hi, 0)];
  const yTicks = niceTicks(lo, hi, Math.max(2, Math.round((size.height - MARGIN.top - MARGIN.bottom) / 48)));
  const yDomain: [number, number] =
    yTicks.length > 1 ? [yTicks[0] ?? lo, yTicks[yTicks.length - 1] ?? hi] : [lo - 1, hi + 1];
  const yStep = yTicks.length > 1 ? (yTicks[1] ?? 0) - (yTicks[0] ?? 0) : 0;
  const yLabels = yTicks.map((t) => tickText(t, null, locale, yStep));

  // Direct labels for two to four lines or areas, at their right ends.
  const direct = (spec.type === 'line' || spec.type === 'area') && count >= 2 && count <= 4;
  const right = MARGIN.right + (direct ? Math.min(120, Math.max(...seriesLabels.map((l) => l.length)) * CHAR + 12) : 0);
  const left = Math.max(...yLabels.map((l) => l.length), 1) * CHAR + 12;
  const frame = {
    x: left,
    y: MARGIN.top,
    width: Math.max(1, size.width - left - right),
    height: Math.max(1, size.height - MARGIN.top - MARGIN.bottom),
  };
  const y = linearScale(yDomain, [frame.y + frame.height, frame.y]);
  const baseline = spec.type === 'bar' || spec.type === 'area' ? y(0) : null;
  const yAxis: Axis = {
    ticks: yTicks.map((t, i) => ({ at: y(t), label: yLabels[i] ?? '' })),
    title: count === 1 ? (seriesLabels[0] ?? '') : '',
  };

  // x: bands of categories, or a number, time or row axis.
  let xAxis: Axis;
  let positionXs: Float64Array;
  let position: (k: number) => CursorPosition;
  const points: Float64Array[] = [];
  const rects: Bar[][] = spec.series.map(() => []);
  const yOf = (v: number | null): number | null => (finite(v) ? y(v) : null);
  if (onCategories) {
    const names = [...data.categories.map(categoryText), ...(withOther ? [labels.other] : [])];
    const band = bandScale(names.length, [frame.x, frame.x + frame.width], spec.type === 'bar' ? 0.2 : 0);
    // Every k-th label, so none overlap.
    const widest = Math.min(LABEL_MAX, Math.max(1, ...names.map((l) => [...l].length))) * CHAR + 8;
    const every = Math.max(1, Math.ceil(widest / band.step));
    xAxis = {
      ticks: names.flatMap((name, k) => (k % every === 0 ? [{ at: band.at(k), label: clipLabel(name, LABEL_MAX) }] : [])),
      title: visibleControls(labels.x),
    };
    positionXs = Float64Array.from(names, (_, k) => band.at(k));
    position = (k) => {
      const values = valuesAt(k);
      return k < names.length ? { x: band.at(k), label: names[k] ?? '', values, ys: values.map(yOf) } : NOWHERE;
    };
    const barWidth = Math.max(1, (band.width - (count - 1) * BAR_GAP) / count);
    spec.series.forEach((_, i) => {
      const xy = new Float64Array(names.length * 2);
      names.forEach((_name, k) => {
        const v = valuesAt(k)[i] ?? null;
        const at = band.at(k);
        xy[2 * k] = at;
        xy[2 * k + 1] = finite(v) ? y(v) : Number.NaN;
        if (spec.type === 'bar' && finite(v) && baseline !== null)
          rects[i]?.push({ x: at - band.width / 2 + i * (barWidth + BAR_GAP), y: y(v), width: barWidth, base: baseline });
      });
      points.push(xy);
    });
  } else {
    let [xMin, xMax] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const s of data.series) for (const x of s.xs) [xMin, xMax] = [Math.min(xMin, x), Math.max(xMax, x)];
    if (xMin > xMax) [xMin, xMax] = [0, 1];
    const tickCount = Math.max(2, Math.floor(frame.width / 90));
    let ticks: number[];
    let unit: TimeUnit | null = null;
    let xDomain: [number, number];
    if (data.axis === 'time') {
      ({ at: ticks, unit } = timeTicks(xMin, xMax, tickCount));
      xDomain = xMin === xMax ? [xMin - DAY / 2, xMax + DAY / 2] : [xMin, xMax];
    } else {
      ticks = niceTicks(xMin, xMax, tickCount).filter((t) => data.axis !== 'row' || Number.isInteger(t));
      xDomain = ticks.length > 1 ? [Math.min(ticks[0] ?? xMin, xMin), Math.max(ticks[ticks.length - 1] ?? xMax, xMax)] : [xMin - 1, xMax + 1];
    }
    const x = linearScale(xDomain, [frame.x, frame.x + frame.width]);
    const xStep = ticks.length > 1 ? (ticks[1] ?? 0) - (ticks[0] ?? 0) : 0;
    xAxis = { ticks: ticks.map((t) => ({ at: x(t), label: tickText(t, unit, locale, xStep) })), title: visibleControls(labels.x) };
    const withTime = data.axis === 'time' && data.series.some((s) => s.xs.some((t) => t % DAY !== 0));
    const text = (v: number): string =>
      data.axis === 'time' ? timeText(v, withTime) : data.axis === 'row' ? labels.row(v) : valueText(v, locale);
    for (const s of data.series) {
      const xy = new Float64Array(s.xs.length * 2);
      s.xs.forEach((v, k) => {
        const value = s.ys[k] ?? null;
        xy[2 * k] = x(v);
        xy[2 * k + 1] = finite(value) ? y(value) : Number.NaN;
      });
      points.push(xy);
    }
    const cursor = cursorPositions(data.series);
    positionXs = cursor.ats.map(x);
    position = (k) => {
      const at = cursor.ats[k];
      if (at === undefined) return NOWHERE;
      const values = cursor.valuesAt(k);
      return { x: x(at), label: text(at), values, ys: values.map(yOf) };
    };
  }

  const series: PlotSeries[] = spec.series.map((_, i) => {
    const xy = points[i] ?? new Float64Array();
    const style = i % SERIES_STYLES.length;
    const symbol = SERIES_STYLES[style]?.symbol ?? 'circle';
    const pointCount = xy.length / 2;
    const lined = spec.type === 'line' || spec.type === 'area';
    // Drawn at most a few points per pixel, so a path stays small however many points the core sent.
    const drawn = lined && !onCategories ? perPixel(xy) : xy;
    return {
      style,
      label: seriesLabels[i] ?? '',
      line: lined ? linePath(drawn) : null,
      area: spec.type === 'area' && baseline !== null ? areaPath(drawn, baseline) : null,
      bars: spec.type === 'bar' ? barPath(rects[i] ?? [], BAR_RADIUS) : null,
      dots:
        spec.type === 'scatter'
          ? dotsPath(distinctPixels(xy), symbol, pointCount <= DOTS_MAX_LARGE ? 8 : 4)
          : lined && pointCount <= MARKERS_MAX
            ? dotsPath(xy, symbol, 8)
            : null,
      rects: rects[i] ?? [],
    };
  });

  const directLabels = direct ? endLabels(points, seriesLabels, frame.x + frame.width + 6) : [];
  return {
    ...empty,
    type: spec.type,
    frame,
    xAxis,
    yAxis,
    baseline,
    series,
    slices: [],
    excluded: 0,
    legend,
    directLabels,
    positionXs,
    position,
  };
}

/** Each series' label beside its last point, nudged apart so none overlap. */
function endLabels(points: readonly Float64Array[], labels: readonly string[], x: number): Plot['directLabels'] {
  const found = points.flatMap((xy, style) => {
    for (let k = xy.length - 2; k >= 0; k -= 2) {
      const y = xy[k + 1] ?? Number.NaN;
      if (Number.isFinite(y)) return [{ x, y, label: labels[style] ?? '', style }];
    }
    return [];
  });
  found.sort((a, b) => a.y - b.y);
  for (let i = 1; i < found.length; i++) {
    const [previous, label] = [found[i - 1], found[i]];
    if (previous && label) label.y = Math.max(label.y, previous.y + DIRECT_LABEL_GAP);
  }
  return found;
}
