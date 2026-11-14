import type { ConnectionConfig, ConnectionGroup, EnvironmentTag } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { ENVIRONMENT_ORDER } from '../composables/format';

// The start page's connection list (WP 1.11 scope item 1, start-page redesign, UI-4a): which groups are collapsed
// (kept in uiState), the search text, and the pure functions that lay the list out and plan drag-and-drop moves. A
// Project is a workspace (UI design pass principle 9, UI-19): the start page passes only the connections its scope
// shows, so the list has no Project headings.

export const COLLAPSED_KEY = 'connections.tree.collapsed';
/** The "Not in a group" row's id, and its key in the collapsed set (group ids are UUIDs). */
export const UNGROUPED = 'ungrouped';

/** What the list shows: connections matching the search text. */
export interface TreeFilter {
  query: string;
  /**
   * Whether the page lists a connection at all (its Project scope, UI-19). A group that holds connections, none of
   * them listed, is left out; a group with no connections at all still shows: it is where a new one starts.
   */
  listed?: (connection: ConnectionConfig) => boolean;
}

/** A group header's summary: how many connections it holds (after the filter) and their environments. */
interface Summary {
  count: number;
  environments: EnvironmentTag[];
}

export type TreeRow =
  | ({ kind: 'group'; id: string; depth: number; group: ConnectionGroup; expanded: boolean } & Summary)
  | ({ kind: 'ungrouped'; id: typeof UNGROUPED; depth: number; expanded: boolean } & Summary)
  | { kind: 'connection'; id: string; depth: number; connection: ConnectionConfig };

export type DropPosition = 'before' | 'after' | 'inside';

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

/** Whether a connection passes the filter: the search text in its name, host, database, file or environment. */
export function matches(connection: ConnectionConfig, filter: TreeFilter): boolean {
  const q = filter.query.trim().toLowerCase();
  if (q === '') return true;
  return [
    connection.name,
    connection.host,
    connection.database,
    connection.file,
    connection.environment,
  ].some((field) => field?.toLowerCase().includes(q) ?? false);
}

const summarize = (connections: readonly ConnectionConfig[]): Summary => ({
  count: connections.length,
  environments: ENVIRONMENT_ORDER.filter((e) => connections.some((c) => c.environment === e)),
});

/**
 * The rows on screen: the connections in their groups, depth first, a group's subgroups, then its connections;
 * connections outside any group last, under "Not in a group" when there are groups. While filtering, only matching
 * connections and their ancestor groups show, all expanded.
 */
export function layoutTree(
  connections: readonly ConnectionConfig[],
  groups: readonly ConnectionGroup[],
  collapsed: ReadonlySet<string>,
  filter: TreeFilter,
): TreeRow[] {
  const filtering = filter.query.trim() !== '';
  const open = (id: string): boolean => filtering || !collapsed.has(id);
  const listed = filter.listed ?? (() => true);
  return layoutGroups(
    connections.filter((c) => listed(c) && matches(c, filter)),
    connections,
    groups,
    open,
    filtering,
  );
}

/**
 * `visible` in the user's groups. A group with none of them is left out while filtering, and when it holds other
 * connections (`all`) that the scope doesn't list.
 */
function layoutGroups(
  visible: readonly ConnectionConfig[],
  all: readonly ConnectionConfig[],
  groups: readonly ConnectionGroup[],
  open: (id: string) => boolean,
  filtering: boolean,
): TreeRow[] {
  const known = new Set(groups.map((g) => g.id));
  const parentOf = (g: ConnectionGroup): string | null =>
    g.parentId !== null && known.has(g.parentId) ? g.parentId : null;
  const groupOf = (c: ConnectionConfig): string | null =>
    c.groupId !== null && known.has(c.groupId) ? c.groupId : null;
  const inside = (
    groupId: string,
    from: readonly ConnectionConfig[] = visible,
    seen: ReadonlySet<string> = new Set(),
  ): ConnectionConfig[] =>
    seen.has(groupId)
      ? []
      : [
          ...from.filter((c) => groupOf(c) === groupId),
          ...groups
            .filter((g) => parentOf(g) === groupId)
            .flatMap((g) => inside(g.id, from, new Set([...seen, groupId]))),
        ];

  const rows: TreeRow[] = [];
  const walk = (parentId: string | null, depth: number, seen: Set<string>): void => {
    for (const group of groups.filter((g) => parentOf(g) === parentId).sort(byOrder)) {
      if (seen.has(group.id)) continue;
      const summary = summarize(inside(group.id));
      if (summary.count === 0 && (filtering || inside(group.id, all).length > 0)) continue;
      const expanded = open(group.id);
      rows.push({ kind: 'group', id: group.id, depth, group, expanded, ...summary });
      if (expanded) walk(group.id, depth + 1, new Set([...seen, group.id]));
    }
    if (parentId !== null) pushConnections(parentId, depth);
  };
  const pushConnections = (groupId: string | null, depth: number): void => {
    for (const connection of visible.filter((c) => groupOf(c) === groupId).sort(byOrder))
      rows.push({ kind: 'connection', id: connection.id, depth, connection });
  };
  walk(null, 1, new Set());
  const ungrouped = visible.filter((c) => groupOf(c) === null);
  if (rows.length > 0 && ungrouped.length > 0) {
    const expanded = open(UNGROUPED);
    rows.push({ kind: 'ungrouped', id: UNGROUPED, depth: 1, expanded, ...summarize(ungrouped) });
    if (expanded) pushConnections(null, 2);
  } else pushConnections(null, 1);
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
