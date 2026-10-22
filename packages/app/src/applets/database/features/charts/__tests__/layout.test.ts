import type { ChartData, ChartSpec } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { nearestPosition } from '../plot/hit';
import { layoutPlot, type Plot, type PlotInput } from '../plot/layout';

// WP 5.15 plan §2.5: the plot as one pure model of the chart, which the screen and the export both draw.

const labels = (series: number): PlotInput['labels'] => ({
  x: 'x',
  series: Array.from({ length: series }, (_, i) => `s${i}`),
  other: 'Other',
  null: 'NULL',
  row: (n) => `Row ${n}`,
});

function input(spec: Partial<ChartSpec>, data: Partial<ChartData>, size = { width: 600, height: 300 }): PlotInput {
  const series = data.series?.length ?? 1;
  const columns = Array.from({ length: series }, (_, i) => ({ column: `y${i}`, aggregate: 'none' as const }));
  return {
    spec: { type: 'line', x: 'x', series: columns, ...spec },
    data: { axis: 'number', categories: [], series: [], other: null, rows: 0, skipped: 0, sampling: null, ...data },
    labels: labels(series),
    size,
    locale: 'en',
  };
}

const line = (n: number, series = 1): Partial<ChartData> => ({
  axis: 'number',
  series: Array.from({ length: series }, (_, s) => ({
    xs: Array.from({ length: n }, (_, i) => i),
    ys: Array.from({ length: n }, (_, i) => (i % 17) + s),
  })),
});

/** Every cursor position, made as the cursor would ask for them. */
const positionsOf = (plot: Plot) => Array.from(plot.positionXs, (_, k) => plot.position(k));

const bars = (values: number[][], categories?: (string | null)[]): Partial<ChartData> => ({
  axis: 'category',
  categories: categories ?? (values[0] ?? []).map((_, i) => `c${i}`),
  series: values.map((ys) => ({ xs: [], ys })),
});

describe('layoutPlot', () => {
  it('starts bars and areas at 0, while a line takes the data’s own range', () => {
    const high = { axis: 'number' as const, series: [{ xs: [0, 1, 2], ys: [50, 60, 70] }] };
    for (const type of ['bar', 'area'] as const) {
      const data = type === 'bar' ? bars([[50, 60, 70]]) : high;
      expect(layoutPlot(input({ type }, data)).yAxis?.ticks.map((t) => t.label)[0], type).toBe('0');
    }
    expect(layoutPlot(input({}, high)).yAxis?.ticks[0]?.label).toBe('50');
  });

  it('shows a legend for two series or more, and labels up to four lines at their ends', () => {
    expect(layoutPlot(input({}, line(10))).legend).toEqual([]);
    expect(layoutPlot(input({}, line(10, 2))).legend.map((l) => l.label)).toEqual(['s0', 's1']);
    expect(layoutPlot(input({}, line(10, 4))).directLabels).toHaveLength(4);
    expect(layoutPlot(input({}, line(10, 5))).directLabels).toHaveLength(0);
    const labelled = layoutPlot(input({}, line(10, 3))).directLabels.map((l) => l.y).sort((a, b) => a - b);
    for (let i = 1; i < labelled.length; i++) expect((labelled[i] ?? 0) - (labelled[i - 1] ?? 0)).toBeGreaterThanOrEqual(14);
  });

  it('groups bars side by side with a 2 px gap, and adds Other as the last bar', () => {
    const plot = layoutPlot(input({ type: 'bar' }, { ...bars([[1, 2], [3, 4]]), other: { rows: 9, ys: [5, 6] } }));
    expect(plot.xAxis?.ticks.map((t) => t.label)).toEqual(['c0', 'c1', 'Other']);
    expect(positionsOf(plot).map((p) => p.label)).toEqual(['c0', 'c1', 'Other']);
    const [a, b] = plot.series.map((s) => s.rects[0]);
    expect(a && b ? b.x - (a.x + a.width) : null).toBe(2);
  });

  it('thins category labels so none overlap', () => {
    const categories = Array.from({ length: 60 }, (_, i) => `category ${i}`);
    const plot = layoutPlot(input({ type: 'bar' }, bars([categories.map((_, i) => i)], categories), { width: 400, height: 300 }));
    const shown = plot.xAxis?.ticks ?? [];
    expect(shown.length).toBeLessThan(60);
    for (let i = 1; i < shown.length; i++) {
      const gap = (shown[i]?.at ?? 0) - (shown[i - 1]?.at ?? 0);
      expect(gap).toBeGreaterThanOrEqual((shown[i - 1]?.label.length ?? 0) * 7);
    }
  });

  it('labels NULL and shows control characters in labels as escapes', () => {
    const plot = layoutPlot(input({ type: 'bar' }, bars([[1, 2]], [null, 'a\u202Eb'])));
    expect(positionsOf(plot).map((p) => p.label)).toEqual(['NULL', 'a\\u{202E}b']);
  });

  it('keeps the cursor positions in x order with every series’ value, for x values the series share or not', () => {
    const plot = layoutPlot(
      input({}, { axis: 'number', series: [{ xs: [2, 0, 1], ys: [20, 0, 10] }, { xs: [1, 3], ys: [5, 7] }] }),
    );
    expect(positionsOf(plot).map((p) => [p.label, p.values])).toEqual([
      ['0', [0, null]],
      ['1', [10, 5]],
      ['2', [20, null]],
      ['3', [null, 7]],
    ]);
    const xs = Array.from(plot.positionXs);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it('lays out 50,000 points in one task, within a main-thread task’s 50 ms as a benchmark', () => {
    // Once to compile it, as a chart's first draw has; then timed.
    layoutPlot(input({}, line(50_000)));
    const started = performance.now();
    const plot = layoutPlot(input({}, line(50_000)));
    const ms = performance.now() - started;
    console.info(`50,000 points laid out in ${ms.toFixed(1)} ms`);
    expect(plot.series[0]?.line).toMatch(/^M/);
    // A budget, so only as a benchmark (SUITE_BENCH=1, as the result store's): on a busy machine it measures the machine.
    if (process.env['SUITE_BENCH'] === '1') expect(ms).toBeLessThan(50);
  });

  it('draws a pie from the first series, with Other for the core’s folded rows', () => {
    const plot = layoutPlot(input({ type: 'pie' }, { ...bars([[10, 30]], ['a', 'b']), other: { rows: 4, ys: [20] } }));
    expect(plot.xAxis).toBeNull();
    expect(plot.slices.map((s) => s.label)).toEqual(['b', 'a', 'Other']);
    expect(positionsOf(plot).map((p) => p.label)).toEqual(['b', 'a', 'Other']);
  });
});

describe('nearestPosition', () => {
  it('finds the category nearest the pointer by x', () => {
    const plot = layoutPlot(input({ type: 'bar' }, bars([[1, 2, 3]])));
    const middle = plot.positionXs[1] ?? 0;
    expect(nearestPosition(plot, middle + 3, 0)).toBe(1);
  });

  it('finds a scatter point within 32 px of the pointer, and nothing further away', () => {
    const plot = layoutPlot(input({ type: 'scatter' }, { axis: 'number', series: [{ xs: [0, 50, 100], ys: [0, 50, 100] }] }));
    const target = plot.position(1);
    expect(nearestPosition(plot, target.x + 5, (target.ys[0] ?? 0) + 5)).toBe(1);
    expect(nearestPosition(plot, target.x + 5, (target.ys[0] ?? 0) + 60)).toBeNull();
  });
});
