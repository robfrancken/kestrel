import type { TabState } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { Registry } from '../shell/registry';
import { plain, type useWorkspaceStore } from '../shell/stores/workspace';
import type { TabService } from '../shell/types';

type Workspace = ReturnType<typeof useWorkspaceStore>;

/** The TabService of spec 02 §9.3, plus the tab strip's own operations (WP 0.4 item 10). */
export interface ShellTabs extends TabService {
  activate(tabId: string): void;
  /** Moves a tab; pinned tabs stay ahead of unpinned ones. */
  move(tabId: string, toIndex: number): void;
  // Bulk closes skip pinned tabs and stop at the first tab that refuses (Cancel in its close prompt).
  closeOthers(tabId: string): Promise<void>;
  closeToRight(tabId: string): Promise<void>;
  /** Closes every unpinned tab of the active connection. */
  closeAll(): Promise<void>;
  reopenClosed(): string | null;
  next(): void;
  previous(): void;
}

export function createTabService(workspace: Workspace, registry: Registry): ShellTabs {
  const locate = (tabId: string): { bucket: ReturnType<Workspace['current']>; index: number } | null => {
    for (const bucket of workspace.connections) {
      const index = bucket.tabs.findIndex((t) => t.id === tabId);
      if (index >= 0) return { bucket, index };
    }
    return null;
  };

  const sortPinned = (tabs: TabState[]): TabState[] => [
    ...tabs.filter((t) => t.pinned),
    ...tabs.filter((t) => !t.pinned),
  ];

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
    if (bucket.activeTabId === tabId)
      bucket.activeTabId = (bucket.tabs[index] ?? bucket.tabs[index - 1])?.id ?? null;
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
    if (!bucket || bucket.tabs.length === 0) return;
    const index = bucket.tabs.findIndex((t) => t.id === bucket.activeTabId);
    const next = bucket.tabs[(index + delta + bucket.tabs.length) % bucket.tabs.length];
    if (next) bucket.activeTabId = next.id;
  };

  return {
    open(tab, opts = {}) {
      const bucket = workspace.current();
      const full: TabState = { ...tab, id: tab.id ?? uuidv7() };
      const replace =
        opts.replaceId === undefined ? -1 : bucket.tabs.findIndex((t) => t.id === opts.replaceId);
      if (replace >= 0) bucket.tabs.splice(replace, 1, full);
      else bucket.tabs.push(full);
      bucket.tabs = sortPinned(bucket.tabs);
      // A replacement takes over the active state of the tab it replaces.
      if ((opts.activate ?? true) || (replace >= 0 && bucket.activeTabId === opts.replaceId))
        bucket.activeTabId = full.id;
      return full.id;
    },
    close,
    update(tabId, patch) {
      const found = locate(tabId);
      if (!found) return;
      const tab = found.bucket.tabs[found.index] as TabState;
      Object.assign(tab, patch);
      if (patch.pinned !== undefined) found.bucket.tabs = sortPinned(found.bucket.tabs);
    },
    // A tab hidden behind Home isn't the one commands act on (home design §2).
    active: () => (workspace.activeTab && !workspace.home ? plain(workspace.activeTab) : null),
    find: (predicate) => workspace.tabs.find((t) => predicate(t)) ?? null,
    activate(tabId) {
      const found = locate(tabId);
      if (found) found.bucket.activeTabId = tabId;
    },
    move(tabId, toIndex) {
      const found = locate(tabId);
      if (!found) return;
      const tabs = [...found.bucket.tabs];
      const [tab] = tabs.splice(found.index, 1);
      if (!tab) return;
      tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, tab);
      found.bucket.tabs = sortPinned(tabs);
    },
    closeOthers: (tabId) => closeEach(workspace.tabs.filter((t) => t.id !== tabId)),
    async closeToRight(tabId) {
      const index = workspace.tabs.findIndex((t) => t.id === tabId);
      if (index >= 0) await closeEach(workspace.tabs.slice(index + 1));
    },
    closeAll: () => closeEach([...workspace.tabs]),
    reopenClosed() {
      const connectionId = workspace.activeConnectionId;
      if (connectionId === null) return null;
      const tab = workspace.popClosed(connectionId);
      if (!tab) return null;
      const bucket = workspace.current();
      bucket.tabs = sortPinned([...bucket.tabs, tab]);
      bucket.activeTabId = tab.id;
      return tab.id;
    },
    next: () => step(1),
    previous: () => step(-1),
  };
}
