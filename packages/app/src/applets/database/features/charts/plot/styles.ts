// How each series looks (WP 5.15 plan §2.5, §2.10): the theme's chart colours in fixed order, never cycled, each
// with its own dash and marker, so series differ by more than colour in every theme. Classes are written out in full
// so the styles compile them, and so only tokens colour the chart.

export type SeriesSymbol = 'circle' | 'square' | 'triangle' | 'diamond' | 'cross';

export interface SeriesStyle {
  stroke: string;
  fill: string;
  /** A small swatch in HTML (the tooltip). */
  swatch: string;
  /** stroke-dasharray; '' for a solid line. */
  dash: string;
  symbol: SeriesSymbol;
}

export const SERIES_STYLES: readonly SeriesStyle[] = [
  { stroke: 'stroke-chart-1', fill: 'fill-chart-1', swatch: 'bg-chart-1', dash: '', symbol: 'circle' },
  { stroke: 'stroke-chart-2', fill: 'fill-chart-2', swatch: 'bg-chart-2', dash: '6 3', symbol: 'square' },
  { stroke: 'stroke-chart-3', fill: 'fill-chart-3', swatch: 'bg-chart-3', dash: '2 3', symbol: 'triangle' },
  { stroke: 'stroke-chart-4', fill: 'fill-chart-4', swatch: 'bg-chart-4', dash: '8 3 2 3', symbol: 'diamond' },
  { stroke: 'stroke-chart-5', fill: 'fill-chart-5', swatch: 'bg-chart-5', dash: '1 3', symbol: 'cross' },
];

/** A pie's Other slice: neutral, never a series colour. */
export const OTHER_STYLE = { stroke: 'stroke-neutral', fill: 'fill-neutral', swatch: 'bg-neutral', dash: '' } as const;
