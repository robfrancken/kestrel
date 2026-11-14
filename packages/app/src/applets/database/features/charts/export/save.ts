import { CHART_EXPORT_MAX_BYTES, toSuiteError, type ChartExportFormat } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { pickExportPath } from '#app/shared/export-file';
import { svgToPng } from '#app/shared/svg';
import type { FeatureContext } from '#app/shell/types';
import { plotLabels } from '../composables/labels';
import type { ChartDrawn, ChartSession } from '../composables/session';
import { layoutPlot } from '../plot/layout';
import { chartColors, chartSvg } from './svg';
import { chartTsv } from './tsv';

// Exporting the chart (WP 5.15 plan §2.8, CHART-4): SVG or PNG of the plot as the screen draws it. The user picks the
// file (pickExportPath: main's save dialog, which grants the core that one path, or a prompt in a browser), and
// chart.export writes it. A PNG too big for one message is drawn again at its own size, then refused with a toast.
// Copy puts the PNG, or the chart's data as tab-separated text, on the clipboard.

export type ExportContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;
type Source = Pick<ChartSession, 'status' | 'spec' | 'data' | 'drawn'>;

/** Where a chart that never showed (the data table did) is drawn: a slide's proportions, in the app's locale. */
const UNDRAWN: ChartDrawn = { size: { width: 960, height: 540 }, locale: 'en' };

/** What the chart draws, once its points are in. */
function readyOf(source: Source) {
  const spec = source.spec.value;
  const data = source.data.value;
  return source.status.value === 'ready' && spec && data
    ? { spec, data, ...(source.drawn.value ?? UNDRAWN) }
    : null;
}

/** The chart as SVG at the size it's drawn, or null before its points are in. */
function svgOf(ctx: ExportContext, source: Source): string | null {
  const ready = readyOf(source);
  if (!ready) return null;
  const { spec, data, size, locale } = ready;
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const labels = plotLabels(t, spec);
  const title = t('charts.export.imageTitle', {
    type: t(`charts.type.${spec.type}`),
    series: labels.series.join(', '),
    x: labels.x,
  });
  return chartSvg(layoutPlot({ spec, data, labels, size, locale }), chartColors(), title, locale);
}

/** The PNG's base64, at twice the size, else at its own, within one message; null when even that is too big. */
async function pngOf(svg: string): Promise<string | null> {
  for (const scale of [2, 1]) {
    const png = await svgToPng(svg, scale);
    if (png.length <= CHART_EXPORT_MAX_BYTES) return png;
  }
  return null;
}

const tooLarge = (ctx: ExportContext) =>
  ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('charts.export.tooLarge') });

const failed = (ctx: ExportContext, key: string, cause: unknown) =>
  ctx.toasts.show({
    kind: 'error',
    title: ctx.i18n.t(key),
    reason: errorText(toSuiteError(cause), ctx.i18n),
  });

/** Asks where to save the chart and writes it there. False when it isn't drawn, the user cancelled, or it failed. */
export async function saveChart(
  ctx: ExportContext,
  source: Source,
  format: ChartExportFormat,
): Promise<boolean> {
  const svg = svgOf(ctx, source);
  if (svg === null) return false;
  const path = await pickExportPath(ctx, {
    title: ctx.i18n.t('charts.export.title'),
    label: ctx.i18n.t('charts.export.label'),
    name: `chart.${format}`,
    extension: format,
  });
  if (!path) return false;
  try {
    const data = format === 'svg' ? svg : await pngOf(svg);
    if (data === null) {
      tooLarge(ctx);
      return false;
    }
    await ctx.core.chart.export({ path, format, data });
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('charts.export.done', { path }) });
    return true;
  } catch (cause) {
    failed(ctx, 'charts.export.failed', cause);
    return false;
  }
}

/** Puts the chart on the clipboard as one PNG. */
export async function copyChartImage(ctx: ExportContext, source: Source): Promise<boolean> {
  const svg = svgOf(ctx, source);
  if (svg === null) return false;
  try {
    const png = await pngOf(svg);
    if (png === null) {
      tooLarge(ctx);
      return false;
    }
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    await ctx.platform.clipboard.writeImage(new Blob([bytes], { type: 'image/png' }));
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('charts.copy.imageDone') });
    return true;
  } catch (cause) {
    failed(ctx, 'charts.copy.failed', cause);
    return false;
  }
}

/** Puts the chart's data (the data table's rows) on the clipboard as tab-separated text. */
export async function copyChartData(ctx: ExportContext, source: Source): Promise<boolean> {
  const ready = readyOf(source);
  if (!ready) return false;
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  try {
    await ctx.platform.clipboard.writeText(chartTsv(ready.data, plotLabels(t, ready.spec), ready.locale));
    ctx.toasts.show({ kind: 'success', title: t('charts.copy.dataDone') });
    return true;
  } catch (cause) {
    failed(ctx, 'charts.copy.failed', cause);
    return false;
  }
}
