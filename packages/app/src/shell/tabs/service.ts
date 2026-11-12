import type { TabState } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { Registry } from '../registry';
import * as model from '../split/model';
import type { Edge, Layout } from '../split/model';
import {
  DATABASE_APPLET,
  plain,
  setLayout,
  type PanedTabs,
  type useWorkspaceStore,
} from '../stores/workspace';
import type { TabService } from '../types';

type Workspace = ReturnType<typeof useWorkspaceStore>;

/**
 * The TabService of spec 02 §9.3, plus the tab strip's own operations (WP 0.4 item 10) and the panes' (WP 5.14, plan
 * §2.3). New tabs open in the active pane; the strip's operations stay within the tab's pane.
 */
export interface ShellTabs extends TabService {
  /** Brings a tab to the front of its pane, and makes that pane the active one. */
  activate(tabId: string): void;
  /** Moves a tab within its pane; pinned tabs stay ahead of unpinned ones. */
  move(tabId: string, toIndex: number): void;
  // Bulk closes skip pinned tabs and stop at the first tab that refuses (Cancel in its close prompt).
  closeOthers(tabId: string): Promise<void>;
  closeToRight(tabId: string): Promise<void>;
  /** Closes every unpinned tab of the active connection, in every pane. */
  closeAll(): Promise<void>;
  /**
   * Reopens the active connection's last closed tab; null when there is none. Throws, keeping the closed tab, where
   * the applet on screen has no shell tabs.
   */
  reopenClosed(): string | null;
  /** Whether the applet on screen has shell tabs and the active connection has a closed tab to reopen. */
  canReopen(): boolean;
  next(): void;
  previous(): void;
  /**
   * A new pane on `edge` of the tab's pane (the active tab's, else the active pane), which the tab moves into, unless
   * it is its pane's only tab: then the new pane opens empty. Returns the new pane's id; null at four panes.
   */
  split(edge: Edge, tabId?: string): string | null;
  /**
   * A new pane on `edge` of `paneId`, holding `tabId` moved from whichever pane holds it (a tab dropped on a pane's
   * edge); a pane it leaves empty closes. Returns the new pane's id; null at four panes or for an unknown pane.
   */
  splitPane(paneId: string, edge: Edge, tabId: string): string | null;
  /** Moves a tab into a pane at `index` (default: the end); a pane it leaves empty closes. */
  moveToPane(tabId: string, paneId: string, index?: number): void;
  /** Moves a tab to the next (1) or previous (-1) pane in reading order, wrapping; the pane it landed in, or null. */
  moveToNeighbour(tabId: string, step: 1 | -1): string | null;
  /** Closes a pane of the active connection; its tabs join the pane before it (else the one after). */
  closePane(paneId: string): void;
  /** Makes a pane the active one; DOM focus is the view's job. */
  focusPane(paneId: string): void;
  /** New sizes for the split at `path` (child indexes from the root). */
  resize(path: readonly number[], sizes: readonly number[]): void;
}

export function createTabService(workspace: Workspace, registry: Registry): ShellTabs {
  const locate = (tabId: string): { bucket: PanedTabs; index: number } | null => {
    for (const bucket of workspace.connections) {
      const index = bucket.tabs.findIndex((t) => t.id === tabId);
      if (index >= 0) return { bucket, index };
    }
    return null;
  };

  /** Sets a tab set's layout, with each pane's pinned tabs first. */
  const place = (bucket: PanedTabs, layout: Layout): void => {
    const pinned = new Set(bucket.tabs.filter((t) => t.pinned).map((t) => t.id));
    setLayout(
      bucket,
      model.pinFirst(layout, (id) => pinned.has(id)),
    );
  };

  /** The tabs of a tab's pane, in strip order. */
  const paneTabs = (tabId: string): TabState[] => {
    const found = locate(tabId);
    const pane = found ? model.paneOf(found.bucket.groups, tabId) : null;
    if (!found || !pane) return [];
    return pane.tabIds.flatMap((id) => found.bucket.tabs.find((t) => t.id === id) ?? []);
  };

  /** Closes in progress, so closing a tab twice at once asks `canClose` once (a double-click on ×). */
  const closing = new Map<string, Promise<boolean>>();

  function close(tabId: string): Promise<boolean> {
    const pending = closing.get(tabId);
    if (pending) return pending;
    const started = closeNow(tabId).finally(() => closing.delete(tabId));
    closing.set(tabId, started);
    return started;
  }

  async function closeNow(tabId: string): Promise<boolean> {
    const found = locate(tabId);
    if (!found) return false;
    const tab = found.bucket.tabs[found.index] as TabState;
    const type = registry.tabTypes.get(tab.type);
    if (type?.canClose && !(await type.canClose(tab))) return false;
    await type?.onClose?.(tab);
    const still = locate(tabId);
    if (!still) return true;
    const { bucket, index } = still;
    bucket.tabs.splice(index, 1);
    workspace.pushClosed(bucket.connectionId, tab);
    place(bucket, model.removeTab(bucket.groups, tabId));
    return true;
  }

  /** Closes the unpinned tabs in order; stops when one is still open afterwards (its `canClose` said no). */
  async function closeEach(tabs: readonly TabState[]): Promise<void> {
    for (const tab of tabs) {
      if (tab.pinned) continue;
      if (!(await close(tab.id)) && locate(tab.id)) return;
    }
  }

  const step = (delta: number): void => {
    const bucket = workspace.activeBucket;
    const pane = workspace.activePane;
    if (!bucket || !pane || pane.tabIds.length === 0) return;
    const index = pane.tabIds.indexOf(pane.activeTabId ?? '');
    const next = pane.tabIds[(index + delta + pane.tabIds.length) % pane.tabIds.length];
    if (next) place(bucket, model.activate(bucket.groups, pane.id, next));
  };

  /** Brings a tab to the front of its pane and makes the pane active. */
  const bringForward = (bucket: PanedTabs, tabId: string): void => {
    const pane = model.paneOf(bucket.groups, tabId);
    if (pane) place(bucket, model.activate(bucket.groups, pane.id, tabId));
  };

  return {
    open(tab, opts = {}) {
      const bucket = workspace.current();
      const full: TabState = { ...tab, id: tab.id ?? uuidv7() };
      const replace =
        opts.replaceId === undefined ? -1 : bucket.tabs.findIndex((t) => t.id === opts.replaceId);
      // A replacement takes over the active state of the tab it replaces.
      const wasActive = replace >= 0 && workspace.activeTab?.id === opts.replaceId;
      if (replace >= 0) {
        bucket.tabs.splice(replace, 1, full);
        place(bucket, model.replaceTab(bucket.groups, opts.replaceId as string, full.id));
      } else {
        bucket.tabs.push(full);
        place(bucket, model.insertTab(bucket.groups, bucket.groups.activeGroupId, full.id));
      }
      if ((opts.activate ?? true) || wasActive) bringForward(bucket, full.id);
      return full.id;
    },
    close,
    update(tabId, patch) {
      const found = locate(tabId);
      if (!found) return;
      const tab = found.bucket.tabs[found.index] as TabState;
      Object.assign(tab, patch);
      if (patch.pinned !== undefined) place(found.bucket, found.bucket.groups);
    },
    // A tab hidden behind Home or a page isn't the one commands act on (home design §2).
    active: () => (workspace.activeTab && !workspace.covered ? plain(workspace.activeTab) : null),
    find: (predicate) => workspace.tabs.find((t) => predicate(t)) ?? null,
    visible(tabId) {
      const bucket = workspace.activeBucket;
      if (workspace.covered || !bucket) return false;
      const pane = model.paneOf(bucket.groups, tabId);
      if (pane?.activeTabId !== tabId) return false;
      // A window too small for its panes shows only the active one (plan §2.9).
      return !workspace.narrow || pane.id === bucket.groups.activeGroupId;
    },
    activate(tabId) {
      const found = locate(tabId);
      if (found) bringForward(found.bucket, tabId);
    },
    move(tabId, toIndex) {
      const found = locate(tabId);
      const pane = found ? model.paneOf(found.bucket.groups, tabId) : null;
      if (found && pane) place(found.bucket, model.moveTab(found.bucket.groups, tabId, pane.id, toIndex));
    },
    closeOthers: (tabId) => closeEach(paneTabs(tabId).filter((t) => t.id !== tabId)),
    async closeToRight(tabId) {
      const tabs = paneTabs(tabId);
      const index = tabs.findIndex((t) => t.id === tabId);
      if (index >= 0) await closeEach(tabs.slice(index + 1));
    },
    closeAll: () => closeEach([...workspace.tabs]),
    reopenClosed() {
      const connectionId = workspace.activeConnectionId;
      if (connectionId === null) return null;
      // First, as it throws outside the database applet: the closed tab stays to reopen later.
      const bucket = workspace.current();
      const tab = workspace.popClosed(connectionId);
      if (!tab) return null;
      bucket.tabs.push(tab);
      place(bucket, model.insertTab(bucket.groups, bucket.groups.activeGroupId, tab.id));
      bringForward(bucket, tab.id);
      return tab.id;
    },
    canReopen() {
      const connectionId = workspace.activeConnectionId;
      return (
        workspace.activeApplet === DATABASE_APPLET &&
        connectionId !== null &&
        (workspace.closed[connectionId]?.length ?? 0) > 0
      );
    },
    next: () => step(1),
    previous: () => step(-1),
    split(edge, tabId) {
      const bucket = workspace.activeBucket;
      if (!bucket) return null;
      const id = tabId ?? workspace.activeTab?.id ?? null;
      const pane = (id === null ? null : model.paneOf(bucket.groups, id)) ?? workspace.activePane;
      if (!pane) return null;
      const moving = id !== null && pane.tabIds.includes(id) && pane.tabIds.length > 1 ? id : null;
      const result = model.split(bucket.groups, pane.id, edge, moving);
      if (!result) return null;
      place(bucket, result.layout);
      return result.paneId;
    },
    splitPane(paneId, edge, tabId) {
      const found = locate(tabId);
      const result = found ? model.split(found.bucket.groups, paneId, edge, tabId) : null;
      if (!found || !result) return null;
      place(found.bucket, result.layout);
      return result.paneId;
    },
    moveToPane(tabId, paneId, index) {
      const found = locate(tabId);
      if (found) place(found.bucket, model.moveTab(found.bucket.groups, tabId, paneId, index));
    },
    moveToNeighbour(tabId, step) {
      const found = locate(tabId);
      if (!found) return null;
      const list = model.panes(found.bucket.groups.root);
      const at = list.findIndex((pane) => pane.tabIds.includes(tabId));
      const target = list.length > 1 && at >= 0 ? list[(at + step + list.length) % list.length] : undefined;
      if (!target) return null;
      place(found.bucket, model.moveTab(found.bucket.groups, tabId, target.id));
      return target.id;
    },
    closePane(paneId) {
      const bucket = workspace.activeBucket;
      if (bucket) place(bucket, model.closePane(bucket.groups, paneId));
    },
    focusPane(paneId) {
      const bucket = workspace.activeBucket;
      if (bucket) place(bucket, model.activate(bucket.groups, paneId));
    },
    resize(path, sizes) {
      const bucket = workspace.activeBucket;
      if (bucket) place(bucket, model.resize(bucket.groups, path, sizes));
    },
  };
}
