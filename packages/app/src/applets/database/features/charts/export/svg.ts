import { visibleControls } from '#app/shared/controls';
import { escapeXml, tokenColors } from '#app/shared/svg';
import { percentText } from '../plot/format';
import { CHAR, type Plot } from '../plot/layout';
import { legendMarker } from '../plot/marks';
import { SERIES_STYLES } from '../plot/styles';

// The chart as an image file (WP 5.15 plan §2.8, CHART-4): a standalone SVG of the plot the screen draws, at its size,
// with the legend above it and the theme's colours written in; the PNG is drawn from it (shared/svg.ts). Every label
// (column names, categories, ticks) shows its control characters as escapes and is then XML-escaped, colours too. Ids
// are generated (`s1`). The SVG holds no script, foreignObject, link, image or style attribute, and fonts are named by
// family only, so nothing in it runs or loads when it's opened.

/** The theme's colours the image is drawn in, as CSS colour values. */
export interface ChartColors {
  /** chart-1 … chart-5: the series' colours in their fixed order. */
  series: [string, string, string, string, string];
  text: string;
  /** Ticks and the axis title. */
  text2: string;
  /** The x axis. */
  line: string;
  /** The grid. */
  lineFaint: string;
  /** The background, and the gaps between a pie's slices. */
  surface: string;
  /** A pie's Other slice. */
  neutral: string;
}

type Token = 'chart1' | 'chart2' | 'chart3' | 'chart4' | 'chart5' | Exclude<keyof ChartColors, 'series'>;

/** The CSS variables behind the tokens the plot uses (ui-kit's styles.css). */
const TOKENS: Record<Token, string> = {
  chart1: '--chart-1',
  chart2: '--chart-2',
  chart3: '--chart-3',
  chart4: '--chart-4',
  chart5: '--chart-5',
  text: '--foreground',
  text2: '--muted-foreground',
  line: '--border',
  lineFaint: '--line-faint',
  surface: '--background',
  neutral: '--neutral',
};

/** For a token the document doesn't define: no background or grid, marks and text in the viewer's default colour. */
const MISSING: Record<Token, string> = {
  chart1: 'currentColor',
  chart2: 'currentColor',
  chart3: 'currentColor',
  chart4: 'currentColor',
  chart5: 'currentColor',
  text: 'currentColor',
  text2: 'currentColor',
  line: 'currentColor',
  lineFaint: 'none',
  surface: 'none',
  neutral: 'currentColor',
};

export function chartColors(root?: Element): ChartColors {
  const { chart1, chart2, chart3, chart4, chart5, ...rest } = tokenColors(TOKENS, MISSING, root);
  return { series: [chart1, chart2, chart3, chart4, chart5], ...rest };
}

const SANS = 'Geist, system-ui, sans-serif';
const MONO = 'Geist Mono, ui-monospace, monospace';
/** The legend's rows, as the screen's legend: 28 px for one. */
const LEGEND_ROW = 18;
const LEGEND_PAD = 8;
const LEGEND_INSET = 12;
/** A legend item's mark, the gap after it, and the gap before the next item. */
const LEGEND_MARK = 22;
const LEGEND_GAP = 16;

const n = (value: number): string => String(Math.round(value * 10) / 10);
/** A label from the plot, as SVG text. */
const text = (label: string): string => escapeXml(visibleControls(label));

type Colors = { [K in keyof ChartColors]: K extends 'series' ? string[] : string };
const colorOf = (c: Colors, style: number | 'other'): string =>
  style === 'other' ? c.neutral : (c.series[style] ?? c.neutral);
const dashed = (dash: string | undefined): string => (dash ? ` stroke-dasharray="${dash}"` : '');

/** The legend, in rows that wrap at the plot's width, and the height it takes. */
function legend(plot: Plot, c: Colors): { height: number; parts: string[] } {
  if (plot.legend.length === 0) return { height: 0, parts: [] };
  const lined = plot.type === 'line' || plot.type === 'area';
  const parts = ['<g data-legend="">'];
  let x = LEGEND_INSET;
  let row = 0;
  for (const item of plot.legend) {
    const width = LEGEND_MARK + [...visibleControls(item.label)].length * CHAR;
    if (x > LEGEND_INSET && x + width > plot.width - LEGEND_INSET) {
      x = LEGEND_INSET;
      row += 1;
    }
    const color = colorOf(c, item.style);
    const style = item.style === 'other' ? undefined : SERIES_STYLES[item.style];
    const mark =
      style && lined
        ? `<line x1="0" y1="6" x2="16" y2="6" stroke="${color}" stroke-width="2"${dashed(style.dash)}/><path d="${legendMarker(style.symbol)}" fill="${color}"/>`
        : style && plot.type === 'scatter'
          ? `<path d="${legendMarker(style.symbol)}" fill="${color}"/>`
          : `<rect x="2" y="1" width="10" height="10" rx="2" fill="${color}"/>`;
    parts.push(
      `<g transform="translate(${n(x)} ${LEGEND_PAD + row * LEGEND_ROW})">`,
      mark,
      `<text x="${LEGEND_MARK}" y="6" dominant-baseline="middle" fill="${c.text}">${text(item.label)}</text>`,
      '</g>',
    );
    x += width + LEGEND_GAP;
  }
  parts.push('</g>');
  return { height: (row + 1) * LEGEND_ROW + LEGEND_PAD + 2, parts };
}

/** The grid, the ticks and the x axis's title, as the screen draws them. */
function axes(plot: Plot, c: Colors): string[] {
  const { frame } = plot;
  const parts: string[] = [];
  for (const tick of plot.yAxis?.ticks ?? [])
    parts.push(
      `<line x1="${n(frame.x)}" x2="${n(frame.x + frame.width)}" y1="${n(tick.at)}" y2="${n(tick.at)}" stroke="${c.lineFaint}"/>`,
      `<text x="${n(frame.x - 6)}" y="${n(tick.at)}" text-anchor="end" dominant-baseline="middle" fill="${c.text2}" font-family="${MONO}">${text(tick.label)}</text>`,
    );
  if (plot.xAxis) {
    const base = n(plot.baseline ?? frame.y + frame.height);
    parts.push(
      `<line x1="${n(frame.x)}" x2="${n(frame.x + frame.width)}" y1="${base}" y2="${base}" stroke="${c.line}"/>`,
    );
    for (const tick of plot.xAxis.ticks)
      parts.push(
        `<text x="${n(tick.at)}" y="${n(frame.y + frame.height + 16)}" text-anchor="middle" fill="${c.text2}" font-family="${MONO}">${text(tick.label)}</text>`,
      );
    parts.push(
      `<text x="${n(frame.x + frame.width / 2)}" y="${n(plot.height - 4)}" text-anchor="middle" fill="${c.text2}">${text(plot.xAxis.title)}</text>`,
    );
  }
  return parts;
}

/** Each series' marks in a group of its own; its paths are numbers only, made by plot/marks.ts. */
function series(plot: Plot, c: Colors): string[] {
  return plot.series.map((s, i) => {
    const color = colorOf(c, s.style);
    return [
      `<g id="s${i + 1}">`,
      s.area ? `<path d="${s.area}" fill="${color}" fill-opacity="0.2"/>` : '',
      s.bars ? `<path d="${s.bars}" fill="${color}"/>` : '',
      s.line
        ? `<path d="${s.line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"${dashed(SERIES_STYLES[s.style]?.dash)}/>`
        : '',
      s.dots
        ? `<path d="${s.dots}" fill="${color}"${plot.type === 'scatter' ? ' fill-opacity="0.7"' : ''}/>`
        : '',
      '</g>',
    ].join('');
  });
}

/** A pie's slices, each labelled with its share. */
function slices(plot: Plot, c: Colors, locale: string): string[] {
  if (plot.slices.length === 0) return [];
  return [
    '<g data-slices="">',
    ...plot.slices.map(
      (slice) =>
        `<path d="${slice.path}" fill="${colorOf(c, slice.style)}" stroke="${c.surface}" stroke-width="2"/>`,
    ),
    ...plot.slices.map(
      (slice) =>
        `<text x="${n(slice.labelAt.x)}" y="${n(slice.labelAt.y)}" text-anchor="${slice.labelAt.anchor}" dominant-baseline="middle" fill="${c.text}">` +
        `${text(slice.label ?? '')} <tspan fill="${c.text2}" font-family="${MONO}">${text(percentText(slice.share, locale))}</tspan></text>`,
    ),
    '</g>',
  ];
}

function directLabels(plot: Plot, c: Colors): string[] {
  if (plot.directLabels.length === 0) return [];
  return [
    '<g data-labels="">',
    ...plot.directLabels.map(
      (label) =>
        `<text x="${n(label.x)}" y="${n(label.y)}" dominant-baseline="middle" fill="${c.text}">${text(label.label)}</text>`,
    ),
    '</g>',
  ];
}

/** The plot as a standalone SVG, titled `title` (the chart's type, series and x: column names only). */
export function chartSvg(plot: Plot, colors: ChartColors, title: string, locale: string): string {
  const c: Colors = {
    series: colors.series.map(escapeXml),
    text: escapeXml(colors.text),
    text2: escapeXml(colors.text2),
    line: escapeXml(colors.line),
    lineFaint: escapeXml(colors.lineFaint),
    surface: escapeXml(colors.surface),
    neutral: escapeXml(colors.neutral),
  };
  const top = legend(plot, c);
  const width = n(plot.width);
  const height = n(top.height + plot.height);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${SANS}" font-size="12">`,
    `<title>${text(title)}</title>`,
    `<rect width="${width}" height="${height}" fill="${c.surface}"/>`,
    ...top.parts,
    `<g transform="translate(0 ${top.height})">`,
    ...axes(plot, c),
    ...series(plot, c),
    ...slices(plot, c, locale),
    ...directLabels(plot, c),
    '</g>',
    '</svg>',
  ].join('');
}
