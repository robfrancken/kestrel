import type { ResultViewSource } from '#app/shell/types';

// Which of the query tab's results the chart draws (WP 5.15 plan §2.4): the one it was opened from while it is there,
// then the latest run's result of the same statement, then the first.

export function pickSource(
  results: readonly ResultViewSource[],
  openedFrom: string | null,
  statementIndex: number | null,
): ResultViewSource | null {
  return (
    (openedFrom === null ? undefined : results.find((r) => r.id === openedFrom)) ??
    (statementIndex === null ? undefined : results.find((r) => !r.pinned && r.statementIndex === statementIndex)) ??
    results[0] ??
    null
  );
}
