import type { ChartSpec, ColumnMeta } from '@suite/contracts';
import { roleOf } from '@suite/sql-tools';

import { SCATTER_SERIES_MAX, SERIES_SHOWN_MAX } from '../types';

// The chart suggested for a result (WP 5.15 plan §2.2, CHART-1), from its columns' kinds and names, never its rows.

/** A column named like an id (`id`, `customer_id`, `customerId`): never a suggested series or scatter axis. */
export function idLike(name: string): boolean {
  return /^id$/i.test(name) || /_id$/i.test(name) || /[a-z0-9]I[dD]$/.test(name);
}

export function suggestChart(columns: readonly ColumnMeta[]): ChartSpec | null {
  const numbers = columns.filter((c) => roleOf(c) === 'number' && !idLike(c.name)).map((c) => c.name);
  const series = (names: readonly string[], aggregate: 'none' | 'sum') =>
    names.slice(0, SERIES_SHOWN_MAX).map((column) => ({ column, aggregate }));
  const time = columns.find((c) => roleOf(c) === 'time');
  if (time)
    return numbers.length > 0
      ? { type: 'line', x: time.name, series: series(numbers, 'none') }
      : { type: 'bar', x: time.name, series: [{ column: time.name, aggregate: 'count' }] };
  // A uuid is an identifier, not a category worth a bar each.
  const category = columns.find((c) => roleOf(c) === 'category' && c.kind !== 'uuid' && !idLike(c.name));
  if (category)
    return numbers.length > 0
      ? { type: 'bar', x: category.name, series: series(numbers, 'sum') }
      : { type: 'bar', x: category.name, series: [{ column: category.name, aggregate: 'count' }] };
  const [first, ...rest] = numbers;
  if (first !== undefined && rest.length > 0)
    return { type: 'scatter', x: first, series: rest.slice(0, SCATTER_SERIES_MAX).map((column) => ({ column, aggregate: 'none' })) };
  if (first !== undefined) return { type: 'bar', x: null, series: [{ column: first, aggregate: 'none' }] };
  return null;
}
