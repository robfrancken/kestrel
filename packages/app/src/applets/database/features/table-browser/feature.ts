import type { FilterGroup, ObjectRef } from '@suite/contracts';
import { Table2 } from '@lucide/vue';

import { gate } from '#app/shell/gate';
import { defineFeature, type ContextKeys, type FeatureContext, type TabOf } from '#app/shell/types';
import { confirmDiscard } from './composables/discard';
import { useTableBrowserStore } from './stores/table-tabs';
import { DATA_KINDS, normalizePayload, plain, sameRef, type TablePayload } from './types';

// The table browser (WP 2.2, DATA-2…DATA-9, DATA-11, SAFE-5; DATA-12…DATA-15): the `table` tab with server-side
// paging, sorting and filters, staged edits reviewed as exact SQL, foreign-key navigation, picking and reverse
// navigation, bulk edit and paste as new rows, and copy. Other features open it with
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

const inTable = (ctx: ContextKeys): boolean => ctx['tab.type'] === 'table';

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
      titleIsName: (tab: TabOf<TablePayload>) => tab.payload.ref?.name !== undefined,
      canClose: (tab: TabOf<TablePayload>) =>
        useTableBrowserStore().controller(tab.id)?.settlePending() ?? true,
      // Hunt 5 F11, F12: staged changes live only in memory, so closing the window or quitting asks as closing the tab
      // does.
      closing: (tab: TabOf<TablePayload>) => {
        const controller = useTableBrowserStore().controller(tab.id);
        return controller && controller.edits.pending.value > 0 ? () => controller.settlePending() : null;
      },
      onClose: (tab: TabOf<TablePayload>) => useTableBrowserStore().dispose(tab.id),
      status: (tab: TabOf<TablePayload>) => {
        const count = useTableBrowserStore().controller(tab.id)?.edits.pending.value ?? 0;
        return count > 0 ? { modified: true, count } : null;
      },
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
      id: 'tableBrowser.commit',
      title: 'tableBrowser.command.commit',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+S' },
      ...gate([inTable, 'tableBrowser.whyNot.noTable']),
      run: () => {
        const controller = activeController();
        if (controller?.edits.hasChanges()) void controller.review.start();
      },
    },
    {
      id: 'tableBrowser.discard',
      title: 'tableBrowser.command.discard',
      category: 'tableBrowser.category',
      ...gate([inTable, 'tableBrowser.whyNot.noTable']),
      run: async () => {
        const controller = activeController();
        if (controller) await confirmDiscard(context(), controller);
      },
    },
    {
      id: 'tableBrowser.refresh',
      title: 'tableBrowser.command.refresh',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+R' },
      when: inTable,
      run: () => activeController()?.refresh(),
    },
    {
      // F5 refreshes too on Windows and Linux (spec 03 §7.2); a binding holds one chord, so it gets its own
      // palette-less command.
      id: 'tableBrowser.refreshF5',
      title: 'tableBrowser.command.refresh',
      category: 'tableBrowser.category',
      keybinding: { win: 'F5', linux: 'F5' },
      palette: false,
      when: inTable,
      run: () => activeController()?.refresh(),
    },
    {
      id: 'tableBrowser.toggleFilters',
      title: 'tableBrowser.command.toggleFilters',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+F' },
      when: (ctx) => inTable(ctx) && ctx.focus !== 'editor',
      run: () => {
        const controller = activeController();
        controller?.setFiltersOpen(!controller.payload.value.filtersOpen);
      },
    },
    {
      // Database 1.x §3.1 (DATA-13): the Referenced by choices for the selected rows, from the palette. No key.
      id: 'tableBrowser.showReferencedBy',
      title: 'tableBrowser.command.showReferencedBy',
      category: 'tableBrowser.category',
      when: inTable,
      run: () => {
        const controller = activeController();
        if (controller) controller.foreignKeys.dialogOpen.value = true;
      },
    },
    {
      // Database 1.x §4.1 (DATA-15): clipboard rows as staged inserts after a mapping preview. Mod+V still pastes
      // over cells; query.pasteAsNewRows has the same chord in query tabs, so their contexts never overlap.
      id: 'tableBrowser.pasteAsNewRows',
      title: 'tableBrowser.command.pasteAsNewRows',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+Shift+V' },
      when: (ctx) => inTable(ctx) && ctx.focus === 'grid' && ctx['grid.editable'],
      run: () => activeController()?.editing.pasteAsNewRows(),
    },
    {
      id: 'tableBrowser.addRow',
      title: 'tableBrowser.command.addRow',
      category: 'tableBrowser.category',
      keybinding: { key: 'Mod+I' },
      when: inTable,
      run: () => activeController()?.editing.addRow(),
    },
  ],
  menus: [
    // Database 1.x §4.2: Edit ▸ Paste as new rows, shown in table tabs (query.pasteAsNewRows in query tabs).
    { menu: 'app.edit', command: 'tableBrowser.pasteAsNewRows', group: '4-paste', when: inTable },
    {
      menu: 'objectContext',
      command: 'tableBrowser.open',
      title: 'tableBrowser.command.openData',
      group: '0-data',
      order: 1,
      args: (ctx) => ({ ref: ctx.target?.ref }),
      when: (ctx) => DATA_KINDS.has(ctx.target?.ref?.kind ?? 'database'),
    },
  ],
  setup(ctx) {
    return useTableBrowserStore().bind(ctx);
  },
});
