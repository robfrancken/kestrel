// The script's order (WP 5.12 §2.4). Statements run in phases:
//
//   0 drop foreign keys          3 drop tables, then sequences and enums   6 create views and routines
//   1 drop triggers              4 create and alter enums and sequences    7 create triggers
//   2 drop views and routines    5 create tables, rename, then alter       8 add foreign keys
//
// Inside a phase, parts keep the item order (`seq`), except where objects depend on each other: drops of views and
// routines (2) and of tables (3) go dependents first, creates of tables (5: SQLite's keys are inside CREATE TABLE)
// and of views and routines (6) dependencies first. A
// dependency is a name the part's DDL mentions (an over-approximation, which only adds edges). A cycle keeps the
// item order, and the caller is told.

export interface Ordered {
  phase: number;
  /** The order of kinds inside a phase (tables before sequences in phase 3). */
  rank: number;
  seq: number;
  /** The object the part creates or drops, for the dependency sort. */
  name: string | null;
  /** The names its DDL mentions. */
  requires: ReadonlySet<string>;
}

const DEPENDENTS_FIRST = new Set([2, 3]);
const DEPENDENCIES_FIRST = new Set([5, 6]);

function sortGroup<T extends Ordered>(
  group: T[],
  dependenciesFirst: boolean,
  onCycle: (names: string[]) => void,
): T[] {
  const byName = new Map(group.flatMap((p) => (p.name === null ? [] : [[p.name, p] as const])));
  const dependsOn = (p: T): T[] =>
    [...p.requires].flatMap((name) => {
      const found = byName.get(name);
      return found === undefined || found === p ? [] : [found];
    });
  const before = (p: T): T[] =>
    dependenciesFirst ? dependsOn(p) : group.filter((q) => dependsOn(q).includes(p));
  const done = new Set<T>();
  const out: T[] = [];
  let reported = false;
  while (out.length < group.length) {
    const remaining = group.filter((p) => !done.has(p));
    let next = remaining.find((p) => before(p).every((q) => done.has(q)));
    if (next === undefined) {
      if (!reported) onCycle(remaining.flatMap((p) => (p.name === null ? [] : [p.name])));
      reported = true;
      next = remaining[0];
    }
    if (next === undefined) break;
    done.add(next);
    out.push(next);
  }
  return out;
}

/** The parts in the order they run; `onCycle` hears of each group whose dependencies form a cycle. */
export function inOrder<T extends Ordered>(
  parts: readonly T[],
  onCycle: (phase: number, names: string[]) => void,
): T[] {
  const sorted = [...parts].sort((a, b) => a.phase - b.phase || a.rank - b.rank || a.seq - b.seq);
  const out: T[] = [];
  for (let i = 0; i < sorted.length;) {
    const first = sorted[i];
    if (first === undefined) break;
    let end = i;
    while (sorted[end]?.phase === first.phase && sorted[end]?.rank === first.rank) end++;
    const group = sorted.slice(i, end);
    const dependenciesFirst = DEPENDENCIES_FIRST.has(first.phase);
    out.push(
      ...(dependenciesFirst || DEPENDENTS_FIRST.has(first.phase)
        ? sortGroup(group, dependenciesFirst, (names) => onCycle(first.phase, names))
        : group),
    );
    i = end;
  }
  return out;
}
