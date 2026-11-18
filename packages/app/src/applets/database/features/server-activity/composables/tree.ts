import type { ServerProcess } from '@suite/contracts';

// The blocking chains as a tree (WP 5.10 plan §2.9). A blocked session sits under its first listed blocker; its other
// listed blockers are named on its row, and blockers the list doesn't hold (filtered out, cut, or not visible to the
// account) too, with the row kept at the top. A cycle is broken where it would close, so every session shows once.
// Siblings are sorted; the shape stays.

export type SessionColumn =
  'id' | 'user' | 'database' | 'application' | 'client' | 'state' | 'duration' | 'wait';

export interface SessionSort {
  column: SessionColumn;
  direction: 'asc' | 'desc';
}

export interface SessionRow {
  process: ServerProcess;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  /** Listed blockers other than the parent. */
  alsoBlockedBy: string[];
  /** Blockers the list doesn't hold. */
  missingBlockers: string[];
}

const VALUE: Record<SessionColumn, (process: ServerProcess) => string | number | null> = {
  id: (p) => p.id,
  user: (p) => p.user,
  database: (p) => p.database,
  application: (p) => p.applicationName,
  client: (p) => p.clientAddress,
  state: (p) => p.state,
  duration: (p) => p.durationMs,
  wait: (p) => p.wait,
};

/** Compares by the sort's column, nulls last either way, then by id. */
export function compareSessions(sort: SessionSort): (a: ServerProcess, b: ServerProcess) => number {
  const value = VALUE[sort.column];
  const sign = sort.direction === 'asc' ? 1 : -1;
  const byId = (a: ServerProcess, b: ServerProcess) => a.id.localeCompare(b.id, undefined, { numeric: true });
  return (a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? byId(a, b) : x === null ? 1 : -1;
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : String(x).localeCompare(String(y), undefined, { numeric: true });
    return order * sign || byId(a, b);
  };
}

export function sessionRows(
  processes: readonly ServerProcess[],
  opts: { sort: SessionSort; collapsed: ReadonlySet<string> },
): SessionRow[] {
  const sorted = [...processes].sort(compareSessions(opts.sort));
  const listed = new Set(sorted.map((process) => process.id));
  const parent = new Map<string, string>();
  /** True when `ancestor` is `id` or above it already. */
  const reaches = (id: string, ancestor: string): boolean => {
    for (let at: string | undefined = id; at !== undefined; at = parent.get(at))
      if (at === ancestor) return true;
    return false;
  };
  for (const process of sorted) {
    const candidate = process.blockedBy.find((id) => id !== process.id && listed.has(id));
    if (candidate !== undefined && !reaches(candidate, process.id)) parent.set(process.id, candidate);
  }
  const children = new Map<string | null, ServerProcess[]>();
  for (const process of sorted) {
    const key = parent.get(process.id) ?? null;
    children.set(key, [...(children.get(key) ?? []), process]);
  }
  const rows: SessionRow[] = [];
  const visit = (process: ServerProcess, depth: number): void => {
    const kids = children.get(process.id) ?? [];
    const expanded = kids.length > 0 && !opts.collapsed.has(process.id);
    const parentId = parent.get(process.id);
    rows.push({
      process,
      depth,
      hasChildren: kids.length > 0,
      expanded,
      alsoBlockedBy: process.blockedBy.filter((id) => id !== parentId && id !== process.id && listed.has(id)),
      missingBlockers: process.blockedBy.filter((id) => !listed.has(id)),
    });
    if (expanded) for (const kid of kids) visit(kid, depth + 1);
  };
  for (const root of children.get(null) ?? []) visit(root, 0);
  return rows;
}
