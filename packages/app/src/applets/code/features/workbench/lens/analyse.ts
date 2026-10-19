import type { CodeRunEvent, CodeWrite } from '@suite/contracts';

import { dialectForDriver, statementFacts, type StatementFacts } from './shape';

// Query-lens design §3.1, §3.3 and §3.5: a run's queries read as duplicates, N+1 groups and slow queries, from the
// query events alone. Events without the lens facts (an older loader, the mock's showcase) still analyse: they have
// no origin, so they share the "no origin" bucket, and no scratchpad line.

export type QueryEvent = Extract<CodeRunEvent, { type: 'query' }>;

/** One query of the run, as the Queries tab badges it. */
export interface LensQuery {
  /** Its place among the run's queries (not its events). */
  index: number;
  event: QueryEvent;
  /** The connection and the shape: queries with one key are duplicates of each other. */
  key: string;
  /** The first query with this key, or null for that query itself. */
  duplicateOf: number | null;
  /** Same connection, SQL and values as an earlier query. */
  exact: boolean;
  groupId: number | null;
  slow: boolean;
  /** For a statement that isn't a read: its operation, as the writes summary names it, and its affected rows. */
  write: { operation: CodeWrite['operation']; rows: number | null } | null;
}

/** An N+1: three or more SELECTs of one key from one origin, with at least two value sets and no LIMIT above 1. */
export interface LensGroup {
  id: number;
  /** The first table after FROM. */
  table: string | null;
  members: number[];
  totalMs: number;
  origin: QueryEvent['origin'] | null;
  /** The first member's scratchpad line (the first member that has one). */
  scratchpadLine: number | null;
}

export interface Lens {
  queries: LensQuery[];
  groups: LensGroup[];
  /** The slowest query's time, which scales the time bars (0 without queries). */
  maxMs: number;
  counts: { queries: number; duplicates: number; slow: number; totalMs: number; truncated: boolean };
}

/** The fewest queries that make an N+1. */
const N_PLUS_ONE = 3;

/** Shapes by dialect and SQL: Laravel repeats its SQL text, so each text is tokenised once. */
type Shapes = Map<string, StatementFacts>;

interface Memo {
  length: number;
  slowMs: number;
  lens: Lens;
  shapes: Shapes;
}

/**
 * Per events array. A streaming run's record grows in place, so a different length re-runs the analysis (reusing
 * the shapes read so far); a different threshold re-badges it.
 */
const memo = new WeakMap<readonly CodeRunEvent[], Memo>();

/** The lens of a run's events: truncated after the 1,000-query cap (`status truncated queries`). */
export function analyse(events: readonly CodeRunEvent[], options: { slowMs: number }): Lens {
  const seen = memo.get(events);
  if (seen?.length === events.length && seen.slowMs === options.slowMs) return seen.lens;
  const shapes: Shapes = seen?.shapes ?? new Map<string, StatementFacts>();
  const lens = build(events, options.slowMs, shapes);
  memo.set(events, { length: events.length, slowMs: options.slowMs, lens, shapes });
  return lens;
}

/** N+1 candidates: the SELECTs of one key and origin, and their value sets. */
interface Bucket {
  members: number[];
  values: Set<string>;
  origin: QueryEvent['origin'] | null;
  table: string | null;
}

function build(events: readonly CodeRunEvent[], slowMs: number, shapes: Shapes): Lens {
  const queries: LensQuery[] = [];
  const firstOfKey = new Map<string, number>();
  const ran = new Set<string>();
  const buckets = new Map<string, Bucket>();
  const counts = { queries: 0, duplicates: 0, slow: 0, totalMs: 0, truncated: false };
  let maxMs = 0;

  for (const event of events) {
    if (event.type === 'status' && event.code === 'truncated' && event.detail === 'queries')
      counts.truncated = true;
    if (event.type !== 'query') continue;
    const facts = factsOf(shapes, event.sql, event.driver);
    const index = queries.length;
    const key = JSON.stringify([event.connection, facts.shape]);
    const first = firstOfKey.get(key);
    if (first === undefined) firstOfKey.set(key, index);
    const values = JSON.stringify(event.bindings);
    const exactKey = JSON.stringify([event.connection, event.sql, values]);
    const exact = ran.has(exactKey);
    ran.add(exactKey);
    const slow = event.timeMs >= slowMs;
    queries.push({
      index,
      event,
      key,
      duplicateOf: first ?? null,
      exact,
      groupId: null,
      slow,
      write: facts.operation === null ? null : { operation: facts.operation, rows: event.rows ?? null },
    });
    if (first !== undefined) counts.duplicates++;
    if (slow) counts.slow++;
    counts.totalMs += event.timeMs;
    maxMs = Math.max(maxMs, event.timeMs);
    // A LIMIT above 1 (chunkById() pages) isn't an N+1; LIMIT 1 (belongsTo lazy loads) and no LIMIT are.
    if (facts.select && (facts.limit === null || facts.limit <= 1)) {
      const origin = event.origin ?? null;
      const id = JSON.stringify([key, origin?.file ?? null, origin?.line ?? null]);
      let bucket = buckets.get(id);
      if (!bucket) {
        bucket = { members: [], values: new Set(), origin, table: facts.table };
        buckets.set(id, bucket);
      }
      bucket.members.push(index);
      bucket.values.add(values);
    }
  }
  counts.queries = queries.length;
  return { queries, groups: groupsOf(buckets, queries), maxMs, counts };
}

/** The buckets that are N+1s, numbered in the order of their first member (a Map keeps insertion order). */
function groupsOf(buckets: Map<string, Bucket>, queries: LensQuery[]): LensGroup[] {
  const groups: LensGroup[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.members.length < N_PLUS_ONE || bucket.values.size < 2) continue;
    const id = groups.length;
    const members = bucket.members.map((index) => queries[index] as LensQuery);
    for (const member of members) member.groupId = id;
    groups.push({
      id,
      table: bucket.table,
      members: bucket.members,
      totalMs: members.reduce((sum, member) => sum + member.event.timeMs, 0),
      origin: bucket.origin,
      scratchpadLine:
        members.find((member) => member.event.scratchpadLine != null)?.event.scratchpadLine ?? null,
    });
  }
  return groups;
}

function factsOf(shapes: Shapes, sql: string, driver: string | undefined): StatementFacts {
  const dialect = dialectForDriver(driver);
  const id = `${dialect}\n${sql}`;
  let facts = shapes.get(id);
  if (!facts) {
    facts = statementFacts(sql, dialect);
    shapes.set(id, facts);
  }
  return facts;
}
