import {
  ConnectionTabsSchema,
  EDITOR_GROUPS_MAX,
  type ConnectionTabs,
  type EditorSplit,
} from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

// Panes (WP 5.14, plan §2.2): the layout tree of one connection's tabs, as the contract's `ConnectionTabs.groups`
// holds it (a pane is the contract's editor group). Pure functions, no Vue: each takes a layout (a reactive one too)
// and returns a new one in normal form, keeping the contract's invariants: at most EDITOR_GROUPS_MAX panes with
// unique ids, each tab in exactly one pane, a pane's front tab among its tabs (null only when it has none), and the
// active pane in the tree.

export type Pane = Extract<EditorSplit, { kind: 'group' }>;
type Split = Extract<EditorSplit, { kind: 'split' }>;
export type Layout = NonNullable<ConnectionTabs['groups']>;
export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** Below these, side by side or stacked, a window shows one pane at a time (plan §2.9). */
export const PANE_MIN_WIDTH = 280;
export const PANE_MIN_HEIGHT = 160;
/** The smallest share a resize handle leaves a pane, in percent. */
export const PANE_MIN_PERCENT = 10;

/** A plain, mutable copy: the input may be a reactive proxy, which structuredClone can't copy. */
const copy = (layout: Layout): Layout => JSON.parse(JSON.stringify(layout)) as Layout;

/** Shares are kept to 4 decimals and never reach 0, which the contract refuses. */
const share = (value: number): number => Math.max(0.0001, Math.round(value * 10_000) / 10_000);

export function single(tabIds: readonly string[], activeTabId: string | null): Layout {
  const id = uuidv7();
  const front = activeTabId !== null && tabIds.includes(activeTabId) ? activeTabId : (tabIds[0] ?? null);
  return { root: { kind: 'group', id, tabIds: [...tabIds], activeTabId: front }, activeGroupId: id };
}

/** The panes in reading order: depth first, children in order. */
export function panes(root: EditorSplit): Pane[] {
  return root.kind === 'group' ? [root] : root.children.flatMap(panes);
}

export function paneById(layout: Layout, paneId: string): Pane | null {
  return panes(layout.root).find((pane) => pane.id === paneId) ?? null;
}

export function paneOf(layout: Layout, tabId: string): Pane | null {
  return panes(layout.root).find((pane) => pane.tabIds.includes(tabId)) ?? null;
}

/** Every tab id in reading order. */
export function tabOrder(layout: Layout): string[] {
  return panes(layout.root).flatMap((pane) => pane.tabIds);
}

/** The most panes side by side in any row of the tree, and stacked in any column. */
export function across(root: EditorSplit): { columns: number; rows: number } {
  if (root.kind === 'group') return { columns: 1, rows: 1 };
  const inner = root.children.map(across);
  const sum = (key: 'columns' | 'rows'): number => inner.reduce((total, item) => total + item[key], 0);
  const max = (key: 'columns' | 'rows'): number => Math.max(...inner.map((item) => item[key]));
  return root.direction === 'row'
    ? { columns: sum('columns'), rows: max('rows') }
    : { columns: max('columns'), rows: sum('rows') };
}

/**
 * A view of `width` × `height` px is too small for the tree's panes side by side or stacked (plan §2.9): it shows the
 * active pane alone. One pane never is, and neither is a view not measured yet (0).
 */
export function tooSmall(root: EditorSplit, width: number, height: number): boolean {
  if (root.kind === 'group' || width <= 0 || height <= 0) return false;
  const { columns, rows } = across(root);
  return width < columns * PANE_MIN_WIDTH || height < rows * PANE_MIN_HEIGHT;
}

/** The layout to save: none with one pane, so a window that never splits saves in the v1 format. */
export function saved(layout: Layout): Layout | undefined {
  return layout.root.kind === 'group' ? undefined : layout;
}

/**
 * A bucket's layout: its saved one when it meets the contract, else one pane holding its tabs in order, so a broken
 * or foreign layout never costs a tab. The schema is built to a fixed depth, so a deep tree is refused, not walked.
 */
export function restore(bucket: ConnectionTabs): Layout {
  const ids = bucket.tabs.map((tab) => tab.id);
  if (!bucket.groups || !ConnectionTabsSchema.safeParse(bucket).success)
    return single(ids, bucket.activeTabId);
  return finish(copy(bucket.groups));
}

/** Only the tabs in `keep`, without the panes that are left empty; null when no tab is left. */
export function prune(layout: Layout, keep: ReadonlySet<string>): Layout | null {
  const next = copy(layout);
  for (const pane of panes(next.root)) {
    pane.tabIds = pane.tabIds.filter((id) => keep.has(id));
    if (pane.activeTabId !== null && !keep.has(pane.activeTabId)) pane.activeTabId = null;
  }
  const left = panes(next.root).filter((pane) => pane.tabIds.length > 0);
  if (left.length === 0) return null;
  for (const pane of panes(next.root)) if (pane.tabIds.length === 0) next.root = without(next.root, pane.id);
  return finish(next);
}

/**
 * A new pane on `edge` of `paneId`, holding `tabId` (moved from its pane) or nothing; it becomes the active pane.
 * Null at EDITOR_GROUPS_MAX panes or for a pane that isn't there.
 */
export function split(
  layout: Layout,
  paneId: string,
  edge: Edge,
  tabId: string | null,
): { layout: Layout; paneId: string } | null {
  const next = copy(layout);
  const found = locate(next.root, paneId);
  if (!found || panes(next.root).length >= EDITOR_GROUPS_MAX) return null;
  const direction = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const before = edge === 'left' || edge === 'top';
  const fresh: Pane = { kind: 'group', id: uuidv7(), tabIds: [], activeTabId: null };
  const { parent, index } = found;
  if (parent?.direction === direction) {
    const half = (parent.sizes[index] ?? 0) / 2;
    parent.sizes[index] = half;
    parent.children.splice(before ? index : index + 1, 0, fresh);
    parent.sizes.splice(before ? index : index + 1, 0, half);
  } else {
    const pair: Split = {
      kind: 'split',
      direction,
      sizes: [0.5, 0.5],
      children: before ? [fresh, found.node] : [found.node, fresh],
    };
    if (parent) parent.children[index] = pair;
    else next.root = pair;
  }
  next.activeGroupId = fresh.id;
  if (tabId !== null && paneOf(next, tabId)) {
    detach(next, tabId);
    fresh.tabIds.push(tabId);
    fresh.activeTabId = tabId;
  }
  return { layout: finish(next), paneId: fresh.id };
}

/**
 * Moves a tab into a pane at `index` of that pane's tabs (default: the end), where it becomes the front tab and that
 * pane the active one; a pane it leaves empty closes. Within its own pane it only reorders.
 */
export function moveTab(layout: Layout, tabId: string, toPaneId: string, index?: number): Layout {
  const next = copy(layout);
  const target = locate(next.root, toPaneId)?.node as Pane | undefined;
  const source = paneOf(next, tabId);
  if (!target || !source) return layout;
  const within = source.id === target.id;
  const front = target.activeTabId;
  detach(next, tabId, toPaneId);
  const at = Math.max(0, Math.min(index ?? target.tabIds.length, target.tabIds.length));
  target.tabIds.splice(at, 0, tabId);
  if (within) target.activeTabId = front;
  else {
    target.activeTabId = tabId;
    next.activeGroupId = target.id;
  }
  return finish(next);
}

/** A new tab id in an old one's place: its pane, its position and its front state. An id already placed is refused. */
export function replaceTab(layout: Layout, tabId: string, withId: string): Layout {
  if (!paneOf(layout, tabId) || paneOf(layout, withId)) return layout;
  const next = copy(layout);
  const pane = paneOf(next, tabId) as Pane;
  pane.tabIds[pane.tabIds.indexOf(tabId)] = withId;
  if (pane.activeTabId === tabId) pane.activeTabId = withId;
  return finish(next);
}

/** Adds a tab that is in no pane yet; an empty pane makes it its front tab. A tab already placed is left alone. */
export function insertTab(layout: Layout, paneId: string, tabId: string, index?: number): Layout {
  const next = copy(layout);
  const target = locate(next.root, paneId)?.node as Pane | undefined;
  if (!target || paneOf(next, tabId)) return layout;
  target.tabIds.splice(Math.max(0, Math.min(index ?? target.tabIds.length, target.tabIds.length)), 0, tabId);
  target.activeTabId ??= tabId;
  return finish(next);
}

/** Takes a tab out of its pane; the pane closes when that was its last tab, unless it is the only pane. */
export function removeTab(layout: Layout, tabId: string): Layout {
  if (!paneOf(layout, tabId)) return layout;
  const next = copy(layout);
  detach(next, tabId);
  return finish(next);
}

/** Closes a pane, appending its tabs to the pane before it in reading order (else the one after). Nothing closes. */
export function closePane(layout: Layout, paneId: string): Layout {
  const list = panes(layout.root);
  const at = list.findIndex((pane) => pane.id === paneId);
  const into = list[at - 1] ?? list[at + 1];
  if (at < 0 || !into) return layout;
  const next = copy(layout);
  const closing = locate(next.root, paneId)?.node as Pane;
  const target = locate(next.root, into.id)?.node as Pane;
  target.tabIds.push(...closing.tabIds);
  target.activeTabId ??= target.tabIds[0] ?? null;
  if (next.activeGroupId === paneId) next.activeGroupId = target.id;
  next.root = without(next.root, paneId);
  return finish(next);
}

/** Makes a pane the active one and, when given one of its tabs, that tab its front tab. */
export function activate(layout: Layout, paneId: string, tabId?: string): Layout {
  const next = copy(layout);
  const pane = locate(next.root, paneId)?.node as Pane | undefined;
  if (!pane) return layout;
  next.activeGroupId = pane.id;
  if (tabId !== undefined && pane.tabIds.includes(tabId)) pane.activeTabId = tabId;
  return finish(next);
}

/** New sizes for the split at `path` (child indexes from the root), in any positive unit; a mismatch is ignored. */
export function resize(layout: Layout, path: readonly number[], sizes: readonly number[]): Layout {
  const next = copy(layout);
  let node: EditorSplit | undefined = next.root;
  for (const index of path) node = node?.kind === 'split' ? node.children[index] : undefined;
  if (node?.kind !== 'split' || sizes.length !== node.children.length || !sizes.every((s) => s > 0))
    return layout;
  node.sizes = [...sizes];
  return finish(next);
}

/** Pinned tabs first in each pane, each part in its order. `pinned` is asked once per tab. */
export function pinFirst(layout: Layout, pinned: (tabId: string) => boolean): Layout {
  const next = copy(layout);
  for (const pane of panes(next.root)) {
    const [first, rest]: [string[], string[]] = [[], []];
    for (const id of pane.tabIds) (pinned(id) ? first : rest).push(id);
    pane.tabIds = [...first, ...rest];
  }
  return finish(next);
}

function locate(
  root: EditorSplit,
  paneId: string,
  parent: Split | null = null,
  index = 0,
): { node: EditorSplit; parent: Split | null; index: number } | null {
  if (root.kind === 'group') return root.id === paneId ? { node: root, parent, index } : null;
  for (const [i, child] of root.children.entries()) {
    const found = locate(child, paneId, root, i);
    if (found) return found;
  }
  return null;
}

/** The tree without a pane; the root pane can't go. */
function without(root: EditorSplit, paneId: string): EditorSplit {
  const found = locate(root, paneId);
  if (!found?.parent) return root;
  found.parent.children.splice(found.index, 1);
  found.parent.sizes.splice(found.index, 1);
  return root;
}

/**
 * Takes a tab out of its pane (in place). Its front tab becomes the one now at its index, else the one before it. A
 * pane left empty closes unless it is the only one or `keep`, and the pane before it becomes active in its place.
 */
function detach(layout: Layout, tabId: string, keep?: string): void {
  const list = panes(layout.root);
  const at = list.findIndex((pane) => pane.tabIds.includes(tabId));
  const pane = list[at];
  if (!pane) return;
  const index = pane.tabIds.indexOf(tabId);
  pane.tabIds.splice(index, 1);
  if (pane.activeTabId === tabId) pane.activeTabId = pane.tabIds[index] ?? pane.tabIds[index - 1] ?? null;
  if (pane.tabIds.length > 0 || pane.id === keep || list.length === 1) return;
  if (layout.activeGroupId === pane.id) layout.activeGroupId = (list[at - 1] ?? list[at + 1])?.id ?? pane.id;
  layout.root = without(layout.root, pane.id);
}

/**
 * The normal form (plan §2.2): a split with one child becomes that child; a child split in its parent's direction is
 * flattened into it, sizes scaled; sizes sum to 1. With at most four panes this keeps depth and children in bounds.
 */
function normal(node: EditorSplit): EditorSplit {
  if (node.kind === 'group') return node;
  const total = node.sizes.reduce((sum, size) => sum + size, 0) || 1;
  const children: EditorSplit[] = [];
  const sizes: number[] = [];
  for (const [i, raw] of node.children.entries()) {
    const part = (node.sizes[i] ?? 0) / total;
    const child = normal(raw);
    // A split whose panes have all gone (pruning) goes with them.
    if (child.kind === 'split' && child.children.length === 0) continue;
    if (child.kind === 'split' && child.direction === node.direction) {
      const inner = child.sizes.reduce((sum, size) => sum + size, 0) || 1;
      child.children.forEach((grandchild, j) => {
        children.push(grandchild);
        sizes.push((part * (child.sizes[j] ?? 0)) / inner);
      });
    } else {
      children.push(child);
      sizes.push(part);
    }
  }
  if (children.length === 1) return children[0] as EditorSplit;
  return { kind: 'split', direction: node.direction, sizes: sizes.map(share), children };
}

/** Normal form, then the front tab and the active pane each where the invariants want them. */
function finish(layout: Layout): Layout {
  layout.root = normal(layout.root);
  const list = panes(layout.root);
  for (const pane of list)
    if (pane.activeTabId === null || !pane.tabIds.includes(pane.activeTabId))
      pane.activeTabId = pane.tabIds[0] ?? null;
  if (!list.some((pane) => pane.id === layout.activeGroupId)) layout.activeGroupId = list[0]?.id ?? '';
  return layout;
}
