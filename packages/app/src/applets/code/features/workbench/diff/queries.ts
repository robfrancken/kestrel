import type { CodeRunEvent } from '@suite/contracts';

import { analyse, type Lens, type LensQuery } from '#app/shared/lens';

// Query-lens design §6.2 "Queries": two runs' queries compared per shape (§3.1), count and time before → after, the
// N+1 groups that appeared or went away, and each run's lens for its summary line. The lens reads the shapes.

/** One shape's queries in each run: a side without the shape has a count of 0. */
export interface ShapeDiff {
  /** The lens's connection-and-shape key. */
  key: string;
  /** The SQL of the shape's first query, from the earlier run when it has one. */
  sql: string;
  before: { count: number; totalMs: number };
  after: { count: number; totalMs: number };
}

/** An N+1 group, named by its shape, its table and its first query's SQL. */
export interface GroupRef {
  key: string;
  table: string | null;
  sql: string;
}

export interface QueriesDiff {
  /** Every shape of either run, in order of first appearance: the earlier run's, then the later run's new ones. */
  shapes: ShapeDiff[];
  /** N+1 groups in the later run with no group of their shape and origin in the earlier one. */
  groupsAppeared: GroupRef[];
  groupsGone: GroupRef[];
  /** Each run's lens, so the view can show both summary lines. */
  lenses: [Lens, Lens];
}

/** The queries of run `before` against those of run `after`, with `slowMs` as the slow-query threshold. */
export function diffQueries(
  before: readonly CodeRunEvent[],
  after: readonly CodeRunEvent[],
  slowMs: number,
): QueriesDiff {
  const lenses: [Lens, Lens] = [analyse(before, { slowMs }), analyse(after, { slowMs })];
  const shapes = new Map<string, ShapeDiff>();
  for (const [side, lens] of lenses.entries())
    for (const query of lens.queries) {
      let shape = shapes.get(query.key);
      if (!shape) {
        shape = {
          key: query.key,
          sql: query.event.sql,
          before: { count: 0, totalMs: 0 },
          after: { count: 0, totalMs: 0 },
        };
        shapes.set(query.key, shape);
      }
      const counts = side === 0 ? shape.before : shape.after;
      counts.count++;
      counts.totalMs += query.event.timeMs;
    }
  const [was, now] = [groupsOf(lenses[0]), groupsOf(lenses[1])];
  return {
    shapes: [...shapes.values()],
    groupsAppeared: [...now].filter(([id]) => !was.has(id)).map(([, group]) => group),
    groupsGone: [...was].filter(([id]) => !now.has(id)).map(([, group]) => group),
    lenses,
  };
}

/** A lens's N+1 groups by shape and origin, as the lens buckets them: a group that moved to another line is new. */
function groupsOf(lens: Lens): Map<string, GroupRef> {
  const groups = new Map<string, GroupRef>();
  for (const group of lens.groups) {
    // A group has at least three members.
    const first = lens.queries[group.members[0] as number] as LensQuery;
    const id = JSON.stringify([first.key, group.origin?.file ?? null, group.origin?.line ?? null]);
    groups.set(id, { key: first.key, table: group.table, sql: first.event.sql });
  }
  return groups;
}
