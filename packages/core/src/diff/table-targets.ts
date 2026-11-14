import type { ObjectRef, TableChange, TableStructure } from '@suite/contracts';

import type { ScriptSource, Step } from './plan';

// The tables a script changes (WP 5.12 §2.4): each collects its changes from every selected item first, so they run
// together and a foreign key drop that two items imply runs once.

export interface TableEntry {
  itemId: string;
  step: Step;
  change: TableChange;
}

export interface TableTarget {
  /** The table's ref after a selected rename. */
  ref: ObjectRef;
  /** Its structure now, under that ref; null for a table the script creates. */
  current: TableStructure | null;
  entries: TableEntry[];
}

export interface TableTargets {
  /** A table the target has, by its name there; null when it has none. */
  existing(name: string): TableTarget | null;
  /** The table of a child item: the parent item's. */
  parentOf(parentId: string | null): TableTarget | null;
  all(): IterableIterator<TableTarget>;
}

/** Adds a change, unless it drops a foreign key the table already drops. */
export function addEntry(table: TableTarget, entry: TableEntry): void {
  const { change } = entry;
  const repeat =
    change.kind === 'dropForeignKey' &&
    table.entries.some((e) => e.change.kind === 'dropForeignKey' && e.change.name === change.name);
  if (!repeat) table.entries.push(entry);
}

export function tableTargets(held: ScriptSource, chosen: ReadonlySet<string>): TableTargets {
  const tables = new Map<string, TableTarget>();
  const tableItem = new Map<string, string>();
  for (const [id, planned] of held.planned)
    if (planned.plan.type === 'alterTable') tableItem.set(planned.plan.table.ref.name, id);

  const existing = (name: string): TableTarget | null => {
    const key = `target:${name}`;
    const found = tables.get(key);
    if (found) return found;
    const current = held.target.tables.find((t) => t.ref.name === name);
    if (!current) return null;
    const itemId = tableItem.get(name);
    const plan = itemId === undefined ? null : held.planned.get(itemId)?.plan;
    const renameTo =
      plan?.type === 'alterTable' && itemId !== undefined && chosen.has(itemId) ? plan.renameTo : null;
    const ref = renameTo === null ? current.ref : { ...current.ref, name: renameTo };
    const target: TableTarget = { ref, current: { ...current, ref }, entries: [] };
    tables.set(key, target);
    return target;
  };

  return {
    existing,
    parentOf(parentId) {
      const parent = parentId === null ? undefined : held.planned.get(parentId)?.plan;
      if (parent?.type === 'alterTable') return existing(parent.table.ref.name);
      if (parent?.type !== 'createTable') return null;
      const key = `new:${parent.table.name}`;
      const found = tables.get(key);
      if (found) return found;
      const { database, schema, name } = parent.table;
      const created: TableTarget = {
        ref: { connectionId: '', database, schema, name, kind: 'table' },
        current: null,
        entries: [],
      };
      tables.set(key, created);
      return created;
    },
    all: () => tables.values(),
  };
}
