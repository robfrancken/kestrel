import type { FilterGroup, ObjectRef } from '@suite/contracts';
import { Table2 } from '@lucide/vue';

import { defineFeature, type FeatureContext, type TabOf } from '../../../../shell/types';
import { useTableBrowserStore } from './stores/table-tabs';
import { normalizePayload, plain, sameRef, type TablePayload } from './types';

// The table browser (WP 2.2, DATA-2…DATA-9, DATA-11, SAFE-5): the `table` tab with server-side paging, sorting and
// filters, staged edits reviewed as exact SQL, foreign-key navigation and copy. Other features open it with
// `tableBrowser.open` and add toolbar items through the `tableToolbar` menu.

const context = (): FeatureContext => {
  const ctx = useTableBrowserStore().context();
  if (!ctx) throw new Error('The table browser feature is not set up');
  return ctx;
};

export interface OpenArgs {
  ref: ObjectRef;
  filters?: FilterGroup;
  newTab?: boolean;
}

/** Opens a table's data, or brings back its tab; `filters` replace the tab's filters. */
export function openTable(ctx: FeatureContext, args: OpenArgs): string {
  const ref = plain(args.ref);
  const existing = args.newTab
    ? null
    : ctx.tabs.find((tab) => tab.type === 'table' && sameRef(normalizePayload(tab.payload).ref, ref));
  if (existing) {
    const id = ctx.tabs.open(existing, { replaceId: existing.id, activate: true });
    if (args.filters) {
      const controller = useTableBrowserStore().controller(id);
      if (controller) void controller.setFilters(args.filters);
      else
        ctx.tabs.update(id, {
          payload: { ...normalizePayload(existing.payload), filters: plain(args.filters), page: 0 },
        });
    }
    return id;
  }
  const payload: TablePayload = {
    ref,
    filters: args.filters ? plain(args.filters) : null,
    sort: [],
    page: 0,
    pageSize: null,
    filtersOpen: args.filters !== undefined,
  };
  return ctx.tabs.open(
    { type: 'table', title: ref.name, connectionId: ref.connectionId, pinned: false, payload },
    { activate: true },
  );
}

const activeController = () => {
  const tab = context().tabs.active();
  return tab?.type === 'table' ? useTableBrowserStore().controller(tab.id) : undefined;
};

export default defineFeature({
  id: 'table-browser',
  tabTypes: [
    {
      type: 'table',
      component: () => import('./components/TableTab.vue'),
      icon: Table2,
      title: (tab: TabOf<TablePayload>) => tab.payload.ref?.name ?? tab.title,
      canClose: (tab: TabOf<TablePayload>) =>
        useTableBrowserStore().controller(tab.id)?.settlePending() ?? true,
      onClose: (tab: TabOf<TablePayload>) => useTableBrowserStore().dispose(tab.id),
    },
  ],
  commands: [
    {
      id: 'tableBrowser.open',
      title: 'tableBrowser.command.open',
      category: 'tableBrowser.category',
      palette: false,
      run: (args) => openTable(context(), args as OpenArgs),
    },
    {
      id: 'tableBrowser.refresh',
      title: 'tableBrowser.command.refresh',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+R' },
      when: (ctx) => ctx['tab.type'] === 'table',
      run: () => activeController()?.refresh(),
    },
  ],
  setup(ctx) {
    return useTableBrowserStore().bind(ctx);
  },
});
