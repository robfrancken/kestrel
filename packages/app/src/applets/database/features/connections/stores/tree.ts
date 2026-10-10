import type { ConnectionConfig, ConnectionGroup } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// The welcome tree (WP 1.11 scope item 1): which groups are collapsed (kept in uiState), the search text, and the
// pure functions that lay the tree out and plan drag-and-drop moves.

export const COLLAPSED_KEY = 'connections.tree.collapsed';

export type TreeRow =
  | { kind: 'group'; id: string; depth: number; group: ConnectionGroup; expanded: boolean }
  | { kind: 'connection'; id: string; depth: number; connection: ConnectionConfig };

export type DropPosition = 'before' | 'after' | 'inside';

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

/** Whether a connection matches the search text (name, host, database or file). */
export function matches(connection: ConnectionConfig, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return [connection.name, connection.host, connection.database, connection.file].some(
    (field) => field?.toLowerCase().includes(q) ?? false,
  );
}

/**
 * The rows on screen, depth first: a group's subgroups, then its connections. While searching, only matching
 * connections and their ancestor groups show, all expanded.
 */
export function layoutTree(
  connections: readonly ConnectionConfig[],
  groups: readonly ConnectionGroup[],
  collapsed: ReadonlySet<string>,
  query: string,
): TreeRow[] {
  const searching = query.trim() !== '';
  const known = new Set(groups.map((g) => g.id));
  const parentOf = (g: ConnectionGroup): string | null =>
    g.parentId !== null && known.has(g.parentId) ? g.parentId : null;
  const groupOf = (c: ConnectionConfig): string | null =>
    c.groupId !== null && known.has(c.groupId) ? c.groupId : null;
  const visible = connections.filter((c) => matches(c, query));
  const hasMatch = (groupId: string): boolean =>
    visible.some((c) => groupOf(c) === groupId) ||
    groups.some((g) => parentOf(g) === groupId && hasMatch(g.id));

  const rows: TreeRow[] = [];
  const walk = (parentId: string | null, depth: number, seen: Set<string>): void => {
    for (const group of groups.filter((g) => parentOf(g) === parentId).sort(byOrder)) {
      if (seen.has(group.id) || (searching && !hasMatch(group.id))) continue;
      const expanded = searching || !collapsed.has(group.id);
      rows.push({ kind: 'group', id: group.id, depth, group, expanded });
      if (expanded) walk(group.id, depth + 1, new Set([...seen, group.id]));
    }
    for (const connection of visible.filter((c) => groupOf(c) === parentId).sort(byOrder))
      rows.push({ kind: 'connection', id: connection.id, depth, connection });
  };
  walk(null, 1, new Set());
  return rows;
}

export interface MoveItem {
  id: string;
  groupId: string | null;
  order: number;
}

/** The `connections.move` items that put `id` at the drop target, renumbering the target group; null = no move. */
export function planConnectionMove(
  connections: readonly ConnectionConfig[],
  id: string,
  target: { kind: 'group' | 'connection'; id: string },
  position: DropPosition,
): MoveItem[] | null {
  const moving = connections.find((c) => c.id === id);
  if (!moving || (target.kind === 'connection' && target.id === id)) return null;
  let groupId: string | null;
  let index: number;
  const siblingsIn = (g: string | null): ConnectionConfig[] =>
    connections.filter((c) => c.groupId === g && c.id !== id).sort(byOrder);
  if (target.kind === 'group' && position === 'inside') {
    groupId = target.id;
    index = siblingsIn(groupId).length;
  } else if (target.kind === 'connection') {
    const anchor = connections.find((c) => c.id === target.id);
    if (!anchor) return null;
    groupId = anchor.groupId;
    index = siblingsIn(groupId).findIndex((c) => c.id === anchor.id) + (position === 'after' ? 1 : 0);
  } else return null;
  const siblings = siblingsIn(groupId);
  siblings.splice(index, 0, moving);
  return siblings.map((c, order) => ({ id: c.id, groupId, order }));
}

export interface GroupMoveItem {
  id: string;
  parentId: string | null;
  order: number;
}

/** The `groups.reorder` items for dropping group `id` on another group; null when it would go into itself. */
export function planGroupMove(
  groups: readonly ConnectionGroup[],
  id: string,
  targetId: string,
  position: DropPosition,
): GroupMoveItem[] | null {
  const moving = groups.find((g) => g.id === id);
  const target = groups.find((g) => g.id === targetId);
  if (!moving || !target) return null;
  // The target, or any of its ancestors, being the moving group would make a cycle.
  for (let at: ConnectionGroup | undefined = target; at; at = groups.find((g) => g.id === at?.parentId))
    if (at.id === id) return null;
  const parentId = position === 'inside' ? target.id : target.parentId;
  const siblings = groups.filter((g) => g.parentId === parentId && g.id !== id).sort(byOrder);
  const index =
    position === 'inside'
      ? siblings.length
      : siblings.findIndex((g) => g.id === target.id) + (position === 'after' ? 1 : 0);
  siblings.splice(index, 0, moving);
  return siblings.map((g, order) => ({ id: g.id, parentId, order }));
}

export const useConnectionsTreeStore = defineStore('connections.tree', () => {
  const collapsed = shallowRef<ReadonlySet<string>>(new Set());
  const query = shallowRef('');
  /** What is being dragged (HTML drag data isn't readable during dragover). */
  const dragging = shallowRef<{ kind: 'group' | 'connection'; id: string } | null>(null);

  async function load(core: CoreClient): Promise<void> {
    const { value } = await core.uiState.get({ key: COLLAPSED_KEY });
    collapsed.value = new Set(Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
  }

  async function toggle(core: CoreClient, groupId: string): Promise<void> {
    const next = new Set(collapsed.value);
    if (next.has(groupId)) next.delete(groupId);
    else next.add(groupId);
    collapsed.value = next;
    await core.uiState.set({ key: COLLAPSED_KEY, value: [...next] });
  }

  return { collapsed, query, dragging, load, toggle };
});
