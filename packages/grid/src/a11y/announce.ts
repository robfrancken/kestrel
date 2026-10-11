import type { SortSpec } from '@suite/contracts';

import type { GridLabels } from '../labels';

// Sort announcements (WP 1.9 item 10): the grid's polite live region reads the sort the owner applied, in
// words, because the header's arrow icons say nothing to a screen reader.

export function sortAnnouncement(
  sort: readonly SortSpec[],
  names: ReadonlyMap<string, string>,
  labels: Pick<GridLabels, 'sortedBy' | 'sortThen' | 'sortRemoved' | 'ascending' | 'descending'>,
): string {
  if (!sort.length) return labels.sortRemoved;
  const parts = sort.map(
    (spec) =>
      `${names.get(spec.column) ?? spec.column}, ${spec.direction === 'asc' ? labels.ascending : labels.descending}`,
  );
  return labels.sortedBy.replace('{columns}', parts.join(labels.sortThen));
}
