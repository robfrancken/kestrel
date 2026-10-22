import type { ChartData } from '@suite/contracts';

import type { ResultViewSource } from '#app/shell/types';

// What the chart says about how its points came to be (WP 5.15 plan §2.7): how the core thinned them, the rows folded
// into Other or left out, a saved chart that didn't fit, and a result cut short. The view words each from the locale.

export type ChartNoticeKind =
  | 'minMax'
  | 'every'
  | 'ranges'
  | 'firstRows'
  | 'other'
  | 'skipped'
  | 'columns'
  | 'truncated'
  | 'pieNegative';

export interface ChartNotice {
  kind: ChartNoticeKind;
  numbers: Record<string, number>;
}

export function noticesOf(input: {
  data: ChartData | null;
  source: Pick<ResultViewSource, 'truncated' | 'rowCount'> | null;
  columnsChanged: boolean;
}): ChartNotice[] {
  const { data, source, columnsChanged } = input;
  const notices: ChartNotice[] = [];
  if (data) {
    const shown = data.series.reduce((n, s) => n + s.ys.length, 0);
    const sampling = data.sampling;
    if (sampling?.kind === 'minMax') notices.push({ kind: 'minMax', numbers: { shown, rows: data.rows } });
    if (sampling?.kind === 'every') notices.push({ kind: 'every', numbers: { step: sampling.step, shown, rows: data.rows } });
    if (sampling?.kind === 'ranges') notices.push({ kind: 'ranges', numbers: { ranges: sampling.ranges } });
    if (sampling?.kind === 'firstRows') notices.push({ kind: 'firstRows', numbers: { rows: sampling.rows } });
    if (data.other) notices.push({ kind: 'other', numbers: { rows: data.other.rows } });
    if (data.skipped > 0) notices.push({ kind: 'skipped', numbers: { rows: data.skipped } });
  }
  if (columnsChanged) notices.push({ kind: 'columns', numbers: {} });
  if (source?.truncated) notices.push({ kind: 'truncated', numbers: { rows: source.rowCount } });
  return notices;
}
