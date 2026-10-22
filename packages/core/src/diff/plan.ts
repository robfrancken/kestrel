import type { DiffItem, TableChange, TableDefinition, TableStructure } from '@suite/contracts';

import type { EnumUse } from './engines/postgres';
import type { EnumObject, ScopeModel, TextObject, TriggerObject } from './model';

// What the core holds behind each DiffItem (WP 5.12 §2.3): the change applying it makes, from which the script is
// built. Never sent to the renderer.

/** When a table change runs: foreign keys dropped first (phase 0), the rest in the middle (5), keys added last (8). */
export type Step = 'drop' | 'alter' | 'add';

export interface TablePart {
  step: Step;
  change: TableChange;
}

export type Plan =
  /** The source's table, retargeted, without the foreign keys that are items of their own. */
  | { type: 'createTable'; table: TableDefinition }
  | { type: 'dropTable'; table: TableStructure }
  /** Table-level changes (comment) of a target table; `renameTo` the source's name when the user paired the two. */
  | { type: 'alterTable'; table: TableStructure; renameTo: string | null; parts: TablePart[] }
  /** A column, index, constraint or foreign key of the parent item's table. */
  | { type: 'tableChild'; parts: TablePart[] }
  | { type: 'trigger'; source: TriggerObject | null; target: TriggerObject | null }
  /** A view, routine or sequence; the source's DDL already retargeted. */
  | { type: 'text'; source: TextObject | null; target: TextObject | null }
  | { type: 'enum'; source: EnumObject | null; target: EnumObject | null; uses: EnumUse[] };

export interface PlannedChange {
  item: DiffItem;
  plan: Plan;
  /** Said in the script when the item is scripted. */
  warnings: string[];
  /** Why the item can't be scripted: it then adds no statement, only this warning. */
  failure: string | null;
}

/** An item before it is numbered: children are numbered right after their table. */
export interface DraftItem extends Omit<DiffItem, 'id' | 'parentId'> {
  plan: Plan;
  warnings: string[];
  failure: string | null;
  children: DraftItem[];
}

/** Sorts drafts by name, as the item list shows them within a kind. */
export const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/**
 * Pairs source and target objects by key, the user's renames first (source key → target key). What is left on
 * either side was added or removed.
 */
export function pair<S, T>(
  sources: readonly S[],
  targets: readonly T[],
  sourceKey: (s: S) => string,
  targetKey: (t: T) => string,
  renames: ReadonlyMap<string, string> = new Map(),
): { added: S[]; removed: T[]; both: [S, T][] } {
  const byKey = new Map(targets.map((t) => [targetKey(t), t]));
  const used = new Set<T>();
  const added: S[] = [];
  const both: [S, T][] = [];
  for (const s of sources) {
    const key = sourceKey(s);
    const t = byKey.get(renames.get(key) ?? key);
    if (t === undefined || used.has(t)) added.push(s);
    else {
      used.add(t);
      both.push([s, t]);
    }
  }
  return { added, removed: targets.filter((t) => !used.has(t)), both };
}

/** One item per object only one side has, and one per pair `differs` tells apart, in name order. */
export function itemsFor<S, T>(
  paired: { added: S[]; removed: T[]; both: [S, T][] },
  differs: (s: S, t: T) => boolean,
  item: (change: DraftItem['change'], s: S | null, t: T | null) => DraftItem,
): DraftItem[] {
  return [
    ...paired.added.map((s) => item('added', s, null)),
    ...paired.removed.map((t) => item('removed', null, t)),
    ...paired.both.filter(([s, t]) => differs(s, t)).map(([s, t]) => item('changed', s, t)),
  ].sort(byName);
}

/** What scripting reads from a held diff. */
export interface ScriptSource {
  planned: ReadonlyMap<string, PlannedChange>;
  target: ScopeModel;
}
