import { suiteError, type ObjectRef, type TableStructure } from '@suite/contracts';

import { otherTable, tableKey, type DiagramModel } from './model';

// "Show related tables" (WP 5.8 plan §2.2): one table and the tables its foreign keys link it to, both ways, up to
// three hops. In a model that is already loaded, neighbourhood() picks them out. In a schema too big to load whole,
// loadRelated() reads them one hop at a time through schema.table, which the core caches per table.

export type RelatedDepth = 1 | 2 | 3;

/** The keys of `key`'s table and of every table within `depth` hops of it, along edges either way. */
export function neighbourhood(model: DiagramModel, key: string, depth: RelatedDepth): Set<string> {
  const links = new Map<string, string[]>();
  const link = (a: string, b: string) => links.set(a, [...(links.get(a) ?? []), b]);
  for (const edge of model.edges) {
    link(edge.from.key, edge.to.key);
    link(edge.to.key, edge.from.key);
  }
  const found = new Set([key]);
  let frontier = [key];
  for (let hop = 0; hop < depth && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const k of frontier)
      for (const other of links.get(k) ?? [])
        if (!found.has(other)) {
          found.add(other);
          next.push(other);
        }
    frontier = next;
  }
  return found;
}

/** Where loadRelated reads a table: schema.table, in the tab. */
export interface TableSource {
  table(ref: ObjectRef, signal: AbortSignal): Promise<TableStructure>;
}

export interface RelatedOptions {
  depth: RelatedDepth;
  /** At most this many tables are read; `limited` says some were left. */
  limit: number;
  /** The engine has schemas (DriverCapabilities.schemas): see otherTable. */
  hasSchemas: boolean;
  signal: AbortSignal;
}

/** Tables read at once. */
const IN_FLIGHT = 4;

/** The tables a structure's keys link it to, out and in. */
function linkedRefs(table: TableStructure, hasSchemas: boolean): ObjectRef[] {
  return [
    ...table.foreignKeys.map((fk) =>
      otherTable(table.ref, fk.referencedSchema, fk.referencedTable, hasSchemas),
    ),
    ...table.referencedBy.map((by) => otherTable(table.ref, by.schema, by.table, hasSchemas)),
  ];
}

const cancelled = () => suiteError('CANCELLED', 'Cancelled');

/**
 * Reads `start` and the tables within `depth` hops of it, each once, at most IN_FLIGHT at a time. A neighbour that
 * can't be read (dropped, or in a schema the account can't see) is left out, so the model draws it as a stub; the start
 * table's own failure rejects. An aborted signal rejects CANCELLED, and no read starts after it.
 */
export async function loadRelated(
  source: TableSource,
  start: ObjectRef,
  { depth, limit, hasSchemas, signal }: RelatedOptions,
): Promise<{ structures: TableStructure[]; limited: boolean }> {
  if (signal.aborted) throw cancelled();
  const structures: TableStructure[] = [];
  const seen = new Set([tableKey(start)]);
  let level = [start];
  let budget = limit;
  let limited = false;
  for (let hop = 0; hop <= depth && level.length > 0; hop++) {
    if (level.length > budget) {
      level = level.slice(0, budget);
      limited = true;
    }
    budget -= level.length;
    const read = await readAll(source, level, signal, hop === 0);
    structures.push(...read);
    if (hop === depth || limited) break;
    level = [];
    for (const table of read)
      for (const ref of linkedRefs(table, hasSchemas)) {
        const key = tableKey(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        level.push({ ...ref, connectionId: start.connectionId });
      }
  }
  return { structures, limited };
}

/** Reads every ref, IN_FLIGHT at a time, in order. Failures reject when `required`, and are left out otherwise. */
async function readAll(
  source: TableSource,
  refs: readonly ObjectRef[],
  signal: AbortSignal,
  required: boolean,
): Promise<TableStructure[]> {
  const results: (TableStructure | null)[] = refs.map(() => null);
  let next = 0;
  const work = async (): Promise<void> => {
    while (next < refs.length) {
      if (signal.aborted) throw cancelled();
      const at = next++;
      const ref = refs[at];
      if (!ref) continue;
      try {
        results[at] = await source.table(ref, signal);
      } catch (error) {
        if (signal.aborted) throw cancelled();
        if (required) throw error;
      }
    }
    if (signal.aborted) throw cancelled();
  };
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, refs.length) }, work));
  return results.filter((r): r is TableStructure => r !== null);
}
