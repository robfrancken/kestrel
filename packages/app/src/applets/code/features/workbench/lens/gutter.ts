import type { Lens } from './analyse';

// Query-lens design §3.1 "Editor gutter": a marker on every scratchpad line that ran queries, with the count, and a
// warning on lines behind an N+1 group or a slow query. Queries without a scratchpad line (an older loader, the mock's
// showcase, framework queries that don't trace back to the scratchpad) get no marker.

/** Markers by scratchpad line: the line's query count, whether to warn, and its queries' indexes in order. */
export function gutterMarks(lens: Lens): Map<number, { count: number; warn: boolean; queries: number[] }> {
  const marks = new Map<number, { count: number; warn: boolean; queries: number[] }>();
  for (const query of lens.queries) {
    const line = query.event.scratchpadLine;
    if (line == null) continue;
    let mark = marks.get(line);
    if (!mark) {
      mark = { count: 0, warn: false, queries: [] };
      marks.set(line, mark);
    }
    mark.count++;
    mark.queries.push(query.index);
    if (query.slow || query.groupId !== null) mark.warn = true;
  }
  return marks;
}
