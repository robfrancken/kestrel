import type { ChartSpec } from '@suite/contracts';

import { visibleControls } from '#app/shared/controls';
import type { PlotInput } from '../plot/layout';

// The plot's words (WP 5.15 plan §2.5): the x axis's title, each series' name ("sum of total"), Other, NULL and a row's
// number, from the locale. Column names are values, never part of a message, with their control characters shown as
// escapes, so the plot's name, the tooltip and the table can show them as they come.

export function plotLabels(t: (key: string, params?: Record<string, unknown>) => string, spec: ChartSpec): PlotInput['labels'] {
  return {
    x: spec.x === null ? t('charts.config.rowNumber') : visibleControls(spec.x),
    series: spec.series.map((s) => t(`charts.seriesLabel.${s.aggregate}`, { column: visibleControls(s.column) })),
    other: t('charts.other'),
    null: t('charts.null'),
    row: (n) => t('charts.row', { n }),
  };
}
