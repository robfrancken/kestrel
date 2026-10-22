import type { ChartData, ChartSpec } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { chartColors, chartSvg, type ChartColors } from '../export/svg';
import { CHART_TYPES, type ChartType } from '../model/fit';
import { layoutPlot, type Plot } from '../plot/layout';

// The chart as a standalone SVG (WP 5.15 plan §2.8, CHART-4): the plot the screen draws, at its size, with the theme's
// colours written in. Every label shows its control characters as escapes and is then XML-escaped; ids are generated;
// nothing in it runs or loads.

const COLORS: ChartColors = {
  series: ['#1d4ed8', '#166534', '#9a3412', '#5b21b6', '#b91c1c'],
  text: '#111113',
  text2: '#52525b',
  line: '#e4e4e7',
  lineFaint: '#0a0a0c0d',
  surface: '#ffffff',
  neutral: '#71717a',
};
const HOSTILE_CATEGORY = '</text><script>alert(1)</script>';
const HOSTILE_COLUMN = 'a"b><svg onload=x>';
const ODD = 'x]]>y\u0000z\u202Eend';
const ELEMENTS = new Set(['svg', 'title', 'g', 'rect', 'line', 'path', 'text', 'tspan']);

const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');

function plotOf(
  spec: ChartSpec,
  data: Partial<ChartData>,
  series: readonly string[] = ['total', 'count'],
): Plot {
  return layoutPlot({
    spec,
    data: {
      axis: 'number',
      categories: [],
      series: [],
      other: null,
      rows: 0,
      skipped: 0,
      sampling: null,
      ...data,
    },
    labels: { x: 'day', series, other: 'Other', null: 'NULL', row: (n) => `Row ${n}` },
    size: { width: 640, height: 320 },
    locale: 'en',
  });
}

const twoLines = (type: ChartType = 'line'): Plot =>
  plotOf(
    {
      type,
      x: 'day',
      series: [
        { column: 'total', aggregate: 'none' },
        { column: 'count', aggregate: 'none' },
      ],
    },
    {
      series: [
        { xs: [0, 1, 2, 3], ys: [4, 8, 6, 9] },
        { xs: [0, 1, 2, 3], ys: [1, 3, 2, 5] },
      ],
    },
  );

/** A chart of each type, from the data that type takes. */
function chartOf(type: ChartType): Plot {
  const one = [{ column: 'total', aggregate: 'sum' as const }];
  if (type === 'bar' || type === 'pie')
    return plotOf(
      { type, x: 'status', series: one },
      {
        axis: 'category',
        categories: ['open', 'paid', 'shipped'],
        series: [{ xs: [], ys: [3, 5, 2] }],
        other: { rows: 4, ys: [2] },
      },
      ['sum of total'],
    );
  if (type === 'scatter')
    return plotOf(
      { type, x: 'a', series: [{ column: 'b', aggregate: 'none' }] },
      { series: [{ xs: [1, 2, 3], ys: [3, 1, 2] }] },
      ['b'],
    );
  return twoLines(type);
}

/** Every element's name and every attribute's name in the document. */
function namesIn(doc: Document): { elements: Set<string>; attributes: Set<string> } {
  const elements = new Set<string>();
  const attributes = new Set<string>();
  for (const el of [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]) {
    elements.add(el.localName);
    for (const attr of el.attributes) attributes.add(attr.name);
  }
  return { elements, attributes };
}

afterEach(() => {
  document.documentElement.removeAttribute('style');
});

describe('chartSvg', () => {
  it('is a standalone SVG that parses, at the plot’s size with the legend above it, titled with the chart', () => {
    const plot = twoLines();
    const svg = chartSvg(plot, COLORS, 'Line chart of total, count by day', 'en');
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.localName).toBe('svg');
    expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    expect(doc.documentElement.getAttribute('width')).toBe(String(plot.width));
    expect(Number(doc.documentElement.getAttribute('height'))).toBeGreaterThan(plot.height);
    expect(doc.querySelector('svg > title')?.textContent).toBe('Line chart of total, count by day');
  });

  it.each(CHART_TYPES)('draws a %s chart with nothing that runs or loads', (type) => {
    const svg = chartSvg(chartOf(type), COLORS, `${type} chart`, 'en');
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    const { elements, attributes } = namesIn(doc);
    expect([...elements].filter((name) => !ELEMENTS.has(name))).toEqual([]);
    expect([...attributes].filter((name) => /^on|^style$|href$/i.test(name))).toEqual([]);
    expect(svg).not.toMatch(/<script|<foreignObject|<a[\s>]|<image|\shref=|xlink:|\sstyle=|url\(|@import/i);
    expect(doc.querySelectorAll('path').length).toBeGreaterThan(0);
  });

  it('escapes a hostile category, column name and title, and shows control characters as escapes', () => {
    const plot = plotOf(
      {
        type: 'bar',
        x: 'label',
        series: [
          { column: 'n', aggregate: 'sum' },
          { column: 'm', aggregate: 'sum' },
        ],
      },
      {
        axis: 'category',
        categories: [HOSTILE_CATEGORY, ODD],
        series: [
          { xs: [], ys: [1, 2] },
          { xs: [], ys: [2, 1] },
        ],
      },
      [HOSTILE_COLUMN, ODD],
    );
    const svg = chartSvg(plot, COLORS, `Bar chart of ${HOSTILE_COLUMN} by ${HOSTILE_CATEGORY}${ODD}`, 'en');
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    const { elements, attributes } = namesIn(doc);
    expect([...elements].filter((name) => !ELEMENTS.has(name))).toEqual([]);
    expect([...attributes].filter((name) => /^on/i.test(name))).toEqual([]);
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<svg onload');
    expect(svg).not.toContain('\u202E');
    expect(svg).not.toContain('\u0000');
    expect(svg).toContain(']]&gt;');
    expect(doc.querySelector('svg > title')?.textContent).toBe(
      `Bar chart of ${HOSTILE_COLUMN} by ${HOSTILE_CATEGORY}x]]>y\\u{0000}z\\u{202E}end`,
    );
    const text = doc.documentElement.textContent ?? '';
    // The axis clips a category to 24 characters; the legend shows a series' name.
    expect(text).toContain(HOSTILE_CATEGORY.slice(0, 23));
    expect(text).toContain(HOSTILE_COLUMN);
    expect(text).toContain('x]]>y\\u{0000}z\\u{202E}');
  });

  it('generates its ids, never from a name', () => {
    const doc = parse(chartSvg(twoLines(), COLORS, 'chart', 'en'));
    const ids = [...doc.querySelectorAll('[id]')].map((el) => el.id);
    expect(ids).toEqual(['s1', 's2']);
  });

  it('draws in the colours given, each series by its dash too, and escapes them', () => {
    const svg = chartSvg(twoLines(), COLORS, 'chart', 'en');
    const doc = parse(svg);
    const line = (id: string) => doc.querySelector(`#${id} path[fill="none"]`);
    expect(line('s1')?.getAttribute('stroke')).toBe(COLORS.series[0]);
    expect(line('s1')?.hasAttribute('stroke-dasharray')).toBe(false);
    expect(line('s2')?.getAttribute('stroke')).toBe(COLORS.series[1]);
    expect(line('s2')?.getAttribute('stroke-dasharray')).toBe('6 3');
    expect(doc.querySelector('svg > rect')?.getAttribute('fill')).toBe(COLORS.surface);

    const hostile = chartSvg(
      twoLines(),
      { ...COLORS, series: ['"/><script>', ...COLORS.series.slice(1)] as ChartColors['series'] },
      'chart',
      'en',
    );
    expect(hostile).not.toContain('<script');
    expect(parse(hostile).getElementsByTagName('parsererror')).toHaveLength(0);
  });

  it('draws the legend and the direct labels', () => {
    const doc = parse(chartSvg(twoLines(), COLORS, 'chart', 'en'));
    expect([...doc.querySelectorAll('[data-legend] text')].map((el) => el.textContent)).toEqual([
      'total',
      'count',
    ]);
    expect([...doc.querySelectorAll('[data-labels] text')].map((el) => el.textContent)).toEqual(
      expect.arrayContaining(['total', 'count']),
    );
  });

  it('draws a pie’s slices with their shares, Other in the neutral colour', () => {
    const doc = parse(chartSvg(chartOf('pie'), COLORS, 'chart', 'en'));
    const slices = [...doc.querySelectorAll('[data-slices] path')];
    expect(slices).toHaveLength(4);
    expect(slices.at(-1)?.getAttribute('fill')).toBe(COLORS.neutral);
    expect([...doc.querySelectorAll('[data-slices] tspan')].map((el) => el.textContent)).toContain('25%');
    expect([...doc.querySelectorAll('[data-legend] text')].map((el) => el.textContent)).toContain('Other');
  });
});

describe('chartColors', () => {
  it('reads the theme’s tokens, with a viewer’s default for one the document doesn’t define', () => {
    document.documentElement.style.setProperty('--chart-1', '#123456');
    document.documentElement.style.setProperty('--foreground', '#abcdef');
    const colors = chartColors();
    expect(colors.series[0]).toBe('#123456');
    expect(colors.text).toBe('#abcdef');
    expect(colors.series[1]).toBe('currentColor');
    expect(colors.surface).toBe('none');
  });
});
