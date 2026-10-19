import type { TabState } from '@suite/contracts';
import { markRaw, shallowRef, type ShallowRef } from 'vue';

import { createQueryTab, type QueryTab, type QueryTabDeps } from '../composables/tab-controller';

// The window's query tabs (spec 03 §6: per-tab state keyed by tab id, disposed when the tab closes). Controllers hold
// editors, row sources and subscriptions, so they live in a plain registry, not in reactive store state.

export const QUERY_TAB_TYPE = 'query';

export interface QueryTabs {
  readonly deps: QueryTabDeps;
  /** Bumps whenever a controller is created or disposed, so effects that peek at controllers re-run. */
  readonly revision: ShallowRef<number>;
  /** The tab's controller, created on first use for a query tab that exists. */
  get(tabId: string): QueryTab | null;
  /** The tab's controller if it exists, without creating it. */
  peek(tabId: string): QueryTab | null;
  /** Every controller there is now. */
  all(): QueryTab[];
  /** Creates the controller of a tab being opened, with its starting text. */
  create(tab: TabState, initialText?: string): QueryTab;
  /** Disposes a tab's controller; `closing` also deletes its draft and closes its session. */
  dispose(tabId: string, closing: boolean): Promise<void>;
  disposeAll(): Promise<void>;
}

let current: QueryTabs | null = null;

/** The registry of the running feature (null before setup and after teardown). */
export function queryTabs(): QueryTabs | null {
  return current;
}

export function createQueryTabs(deps: QueryTabDeps): QueryTabs {
  const controllers = new Map<string, QueryTab>();
  const revision = shallowRef(0);
  const registry: QueryTabs = {
    deps,
    revision,
    get(tabId) {
      const found = controllers.get(tabId);
      if (found) return found;
      const tab = deps.ctx.tabs.find((t) => t.id === tabId && t.type === QUERY_TAB_TYPE);
      return tab ? registry.create(tab) : null;
    },
    peek: (tabId) => controllers.get(tabId) ?? null,
    all: () => [...controllers.values()],
    create(tab, initialText) {
      const controller = markRaw(createQueryTab(tab, deps, initialText));
      controllers.set(tab.id, controller);
      revision.value++;
      return controller;
    },
    async dispose(tabId, closing) {
      const controller = controllers.get(tabId);
      if (!controller) return;
      controllers.delete(tabId);
      revision.value++;
      await controller.dispose(closing);
    },
    async disposeAll() {
      await Promise.allSettled([...controllers.keys()].map((id) => registry.dispose(id, false)));
    },
  };
  current = registry;
  return registry;
}

export function releaseQueryTabs(registry: QueryTabs): void {
  if (current === registry) current = null;
}
