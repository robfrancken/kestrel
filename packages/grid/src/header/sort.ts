import type { SortSpec } from '@suite/contracts';

// Header sorting (WP 1.9 item 3). The grid doesn't sort: it computes the next SortSpec[] and emits it, and the
// owner re-queries and passes the new `sort` back in.

/** Click cycles a column asc → desc → none on its own; Shift+click adds or cycles it inside a multi-sort. */
export function nextSort(current: readonly SortSpec[], column: string, additive: boolean): SortSpec[] {
  const existing = current.find((spec) => spec.column === column);
  const next: SortSpec | null = !existing
    ? { column, direction: 'asc' }
    : existing.direction === 'asc'
      ? { column, direction: 'desc' }
      : null;
  if (!additive) return next ? [next] : [];
  if (!existing) return [...current, { column, direction: 'asc' }];
  return current.flatMap((spec) => (spec.column !== column ? [spec] : next ? [next] : []));
}

export interface SortIndicator {
  direction: SortSpec['direction'];
  /** 1-based position in a multi-column sort; null when the sort has one column. */
  position: number | null;
}

export function sortIndicator(sort: readonly SortSpec[], column: string): SortIndicator | null {
  const index = sort.findIndex((spec) => spec.column === column);
  if (index < 0) return null;
  return { direction: sort[index]!.direction, position: sort.length > 1 ? index + 1 : null };
}
