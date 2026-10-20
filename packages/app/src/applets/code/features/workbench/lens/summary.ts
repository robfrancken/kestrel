import type { Lens } from './analyse';

// Query-lens design §3.1 "Summary line" (`14 queries · 9 duplicates (N+1 on posts) · 1 slow · 63 ms`), as locale keys
// and their values: the Queries tab header and the status line render them, and format the time.

/** The count after the loader's 1,000-query cap. */
const CAPPED = '1000+';

/** The count and the query time always; duplicates (with their N+1 tables) and slow queries when there are any. */
export function summaryParts(lens: Lens): Array<{ key: string; params: Record<string, string | number> }> {
  const { counts } = lens;
  const parts: Array<{ key: string; params: Record<string, string | number> }> = [
    { key: 'code.lens.summary.queries', params: { n: counts.truncated ? CAPPED : counts.queries } },
  ];
  if (counts.duplicates > 0) {
    const tables = [...new Set(lens.groups.flatMap((group) => (group.table === null ? [] : [group.table])))];
    parts.push(
      tables.length > 0
        ? {
            key: 'code.lens.summary.duplicatesN1',
            params: { n: counts.duplicates, tables: tables.join(', ') },
          }
        : { key: 'code.lens.summary.duplicates', params: { n: counts.duplicates } },
    );
  }
  if (counts.slow > 0) parts.push({ key: 'code.lens.summary.slow', params: { n: counts.slow } });
  parts.push({ key: 'code.lens.summary.time', params: { ms: counts.totalMs } });
  return parts;
}
