import type { DiffItem, DiffObjectKind } from '@suite/contracts';

// The diff tree's model (WP 5.12 §2.7): one group per top-level kind, in a fixed order; a table's columns, indexes,
// constraints, foreign keys and triggers under it. A row covers the items it checks: a group all of its items, a
// table itself and its parts, any other row itself. Destructive items start unchecked.

export const GROUPS = [
  'table',
  'view',
  'routine',
  'sequence',
  'enum',
] as const satisfies readonly DiffObjectKind[];
export type GroupKind = (typeof GROUPS)[number];

export interface TreeRow {
  /** The item's id, or `group:<kind>`. */
  id: string;
  level: 1 | 2 | 3;
  group: GroupKind;
  /** null for a group row. */
  item: DiffItem | null;
  covers: string[];
}

export type CheckState = 'true' | 'false' | 'mixed';

const groupId = (kind: GroupKind) => `group:${kind}`;

/** The rows to show, a group only when it has a row; `filter` keeps the items whose name holds it, and their table. */
export function treeRows(items: readonly DiffItem[], filter = ''): TreeRow[] {
  const needle = filter.trim().toLowerCase();
  const matches = (i: DiffItem) => needle === '' || i.name.toLowerCase().includes(needle);
  const children = new Map<string, DiffItem[]>();
  for (const i of items)
    if (i.parentId !== null) children.set(i.parentId, [...(children.get(i.parentId) ?? []), i]);
  const rows: TreeRow[] = [];
  for (const kind of GROUPS) {
    const groupRows: TreeRow[] = [];
    for (const top of items.filter((i) => i.parentId === null && i.kind === kind)) {
      const parts = children.get(top.id) ?? [];
      const shown = matches(top) ? parts : parts.filter(matches);
      if (!matches(top) && shown.length === 0) continue;
      groupRows.push({
        id: top.id,
        level: 2,
        group: kind,
        item: top,
        covers: [top.id, ...parts.map((p) => p.id)],
      });
      for (const part of shown)
        groupRows.push({ id: part.id, level: 3, group: kind, item: part, covers: [part.id] });
    }
    if (groupRows.length === 0) continue;
    const covers = groupRows.filter((r) => r.level === 2).flatMap((r) => r.covers);
    rows.push({ id: groupId(kind), level: 1, group: kind, item: null, covers }, ...groupRows);
  }
  return rows;
}

/** The group row a row is in. */
export const groupOf = (rows: readonly TreeRow[], id: string): TreeRow | undefined => {
  const row = rows.find((r) => r.id === id);
  return row && rows.find((r) => r.id === groupId(row.group));
};

export const initialSelection = (items: readonly DiffItem[]): Set<string> =>
  new Set(items.filter((i) => !i.destructive).map((i) => i.id));

export function checkState(row: TreeRow, checked: ReadonlySet<string>): CheckState {
  const on = row.covers.filter((id) => checked.has(id)).length;
  return on === 0 ? 'false' : on === row.covers.length ? 'true' : 'mixed';
}

/** The selection after a row is toggled: all it covers checked, or none of it when it was all checked. */
export function toggled(row: TreeRow, checked: ReadonlySet<string>): Set<string> {
  const next = new Set(checked);
  const all = checkState(row, checked) === 'true';
  for (const id of row.covers) {
    if (all) next.delete(id);
    else next.add(id);
  }
  return next;
}
