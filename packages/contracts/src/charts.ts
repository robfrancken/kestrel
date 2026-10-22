import { z } from 'zod';

import { CHART_SERIES_MAX } from './history';
import { chosenFileExportSchema } from './paths';

// WP 5.15 (charts from results). `chart.data` reduces a complete result (or its sorted or filtered view) to the points
// its chart draws, in the core, so rows never cross to the renderer; the chart itself (`ChartSpec`) is in history.ts,
// where a saved query keeps it. `chart.export` writes the chart the renderer drew to a file the user chose in main's
// save dialog.

/** The most points one answer holds, over all its series. Past it, the core thins them and says how (`sampling`). */
export const CHART_POINTS_MAX = 50_000;
/** The most categories one axis holds; rows of later categories fold into `other`. */
export const CHART_CATEGORIES_MAX = 1_000;
/** A category label's length (UTF-16 code units); the core cuts a longer one, ending it with "…". */
export const CHART_LABEL_MAX_LENGTH = 200;

/**
 * How x is read: the row number (1-based), a number, a time (UTC milliseconds of its wall-clock text; the app never
 * shifts a time), or a category (the value's text).
 */
export const CHART_AXES = ['row', 'number', 'time', 'category'] as const;
export type ChartAxis = (typeof CHART_AXES)[number];

/** How the points were thinned to fit CHART_POINTS_MAX. */
export type ChartSampling =
  /** Lines and areas without an aggregate: each of `ranges` equal x ranges keeps its lowest and highest point. */
  | { kind: 'minMax'; ranges: number }
  /** Every `step`-th row. */
  | { kind: 'every'; step: number }
  /** With an aggregate: x is grouped into `ranges` equal ranges rather than by exact value. */
  | { kind: 'ranges'; ranges: number }
  /** A category axis without an aggregate, where each row is its own bar: the first `rows` rows. */
  | { kind: 'firstRows'; rows: number };

/** `chart.data`'s answer. */
export interface ChartData {
  axis: ChartAxis;
  /** Category axis only (else empty): each category's label, null for SQL NULL, in the order rows first show it. */
  categories: (string | null)[];
  /**
   * One per `chart.series` entry, in order. On a category axis `xs` is empty and `ys` has one value per category;
   * otherwise `xs` and `ys` pair up. A null y is a missing value: no value, or nothing to average.
   */
  series: { xs: number[]; ys: (number | null)[] }[];
  /** Category axis: the rows of the categories past CHART_CATEGORIES_MAX, folded into one; null when there were none. */
  other: { rows: number; ys: (number | null)[] } | null;
  /** Rows read. */
  rows: number;
  /** Rows left out: no usable x, or no usable value in any series. */
  skipped: number;
  /** null when every point is there. */
  sampling: ChartSampling | null;
}

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const values = z.array(z.number().nullable()).max(CHART_POINTS_MAX);

export const ChartSamplingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('minMax'), ranges: positive }),
  z.object({ kind: z.literal('every'), step: positive }),
  z.object({ kind: z.literal('ranges'), ranges: positive }),
  z.object({ kind: z.literal('firstRows'), rows: positive }),
]);

export const ChartDataSchema = z
  .object({
    axis: z.enum(CHART_AXES),
    categories: z.array(z.string().max(CHART_LABEL_MAX_LENGTH).nullable()).max(CHART_CATEGORIES_MAX),
    series: z
      .array(z.object({ xs: z.array(z.number()).max(CHART_POINTS_MAX), ys: values }))
      .max(CHART_SERIES_MAX),
    other: z.object({ rows: positive, ys: values }).nullable(),
    rows: count,
    skipped: count,
    sampling: ChartSamplingSchema.nullable(),
  })
  .superRefine((data, ctx) => {
    const problem = (message: string): void => void ctx.addIssue({ code: 'custom', message });
    const onCategories = data.axis === 'category';
    if (data.series.reduce((n, s) => n + s.ys.length, 0) > CHART_POINTS_MAX)
      problem(`At most ${CHART_POINTS_MAX} points over all series`);
    if (!onCategories && (data.categories.length > 0 || data.other !== null))
      problem('Only a category axis has categories');
    for (const { xs, ys } of data.series) {
      if (onCategories && (xs.length > 0 || ys.length !== data.categories.length))
        problem('On a category axis each series has one value per category and no x values');
      if (!onCategories && xs.length !== ys.length) problem('Each x value pairs with one value');
    }
    if (data.other && data.other.ys.length !== data.series.length)
      problem('Other has one value per series');
  });

/** What `chart.export` writes: the chart as SVG, or as PNG (its base64). */
export const CHART_EXPORT_FORMATS = ['svg', 'png'] as const;
export type ChartExportFormat = (typeof CHART_EXPORT_FORMATS)[number];
/**
 * `chart.export`'s `data` in UTF-8. A PNG's is its base64, so the image itself is at most 9 MiB. Either way the request
 * stays under one message's 16 MB (spec 02 §4.5).
 */
export const CHART_EXPORT_MAX_BYTES = 12 * 1024 * 1024;

/**
 * `chart.export`'s params. `path` is one the user chose in main's save dialog, and its extension names `format`; a
 * PNG's `data` is base64. The file holds the chart's own points and column names, nothing about the connection.
 */
export interface ChartExport {
  path: string;
  format: ChartExportFormat;
  data: string;
}

export const ChartExportSchema = chosenFileExportSchema(CHART_EXPORT_FORMATS, CHART_EXPORT_MAX_BYTES, 'An exported chart');
