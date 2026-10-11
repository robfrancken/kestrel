import { FileCode, ListChecks, Play, Square, Telescope, WandSparkles } from '@lucide/vue';
import type { TabState } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';
import { createApp, watchEffect } from 'vue';

import { useConnectionsStore } from '../../../../shell/stores/connections';
import { useSettingsStore } from '../../../../shell/stores/settings';
import { useWorkspaceStore } from '../../../../shell/stores/workspace';
import { defineFeature, type FeatureContext, type TabOf } from '../../../../shell/types';
import { createClosePrompt, type ClosePrompt } from './composables/close-prompt';
import { formatTab } from './composables/format';
import { createSchemaCache } from './composables/schema-provider';
import { DEFAULT_PAYLOAD, type QueryTab, type QueryTabPayload } from './composables/tab-controller';
import {
  createQueryTabs,
  QUERY_TAB_TYPE,
  queryTabs,
  releaseQueryTabs,
  type QueryTabs,
} from './stores/query-tabs';

// WP 2.3a: the SQL workspace. Query tabs with durable drafts, running statements with streamed per-statement results,
// messages, sessions and transactions, explain, format, and the entry points history and saved queries call.

export interface NewTabArgs {
  sql?: string;
  connectionId?: string;
  run?: boolean;
}

let feature: FeatureContext | null = null;

/** Mounts the close-mid-transaction dialog in a small app of its own on <body>; it portals like any overlay. */
function mountCloseDialog(ctx: FeatureContext, prompt: ClosePrompt): () => void {
  const el = document.createElement('div');
  el.dataset['testid'] = 'query.host';
  document.body.append(el);
  let app: ReturnType<typeof createApp> | null = null;
  let disposed = false;
  void import('./components/CloseTransactionDialog.vue').then(({ default: CloseTransactionDialog }) => {
    if (disposed) return;
    app = createApp(CloseTransactionDialog, {
      prompt,
      t: (key: string, params?: Record<string, unknown>) => ctx.i18n.t(key, params),
    });
    app.mount(el);
  });
  return () => {
    disposed = true;
    app?.unmount();
    el.remove();
  };
}

const isQuery = (tab: TabState | null): tab is TabState => tab?.type === QUERY_TAB_TYPE;

/** The next free "Query N" number among the window's tabs. */
function nextNumber(i18n: FeatureContext['i18n']): number {
  const workspace = useWorkspaceStore();
  const pattern = new RegExp(`^${i18n.t('query.tab.title', { n: '(\\d+)' })}$`);
  let max = 0;
  for (const bucket of workspace.connections)
    for (const tab of bucket.tabs) {
      const n = Number(pattern.exec(tab.title)?.[1] ?? 0);
      if (tab.type === QUERY_TAB_TYPE && n > max) max = n;
    }
  return max + 1;
}

/** Makes `connectionId` the window's active connection, opening it first when needed. */
async function activate(ctx: FeatureContext, connectionId: string): Promise<void> {
  const workspace = useWorkspaceStore();
  const connections = useConnectionsStore();
  if (workspace.activeConnectionId === connectionId) return;
  if (connections.states[connectionId]?.state !== 'ready')
    connections.opened(await ctx.core.connections.open({ id: connectionId }));
  workspace.setActiveConnection(connectionId);
}

export async function openQueryTab(
  ctx: FeatureContext,
  tabs: QueryTabs,
  args: NewTabArgs & { title?: string; savedQueryId?: string | null },
): Promise<string> {
  if (args.connectionId) await activate(ctx, args.connectionId);
  const connectionId = useWorkspaceStore().activeConnectionId;
  const payload: QueryTabPayload = { ...DEFAULT_PAYLOAD, savedQueryId: args.savedQueryId ?? null };
  const tab: TabState = {
    id: uuidv7(),
    type: QUERY_TAB_TYPE,
    title: args.title ?? ctx.i18n.t('query.tab.title', { n: nextNumber(ctx.i18n) }),
    connectionId,
    pinned: false,
    payload,
  };
  // The controller first, so the tab's component finds its text when it mounts.
  const controller = tabs.create(tab, args.sql ?? '');
  ctx.tabs.open(tab);
  await controller.ready;
  if (args.run) void controller.flow.runAll();
  return tab.id;
}

/** The query tab a command acts on: the one named in its args, or the active one. */
function target(args: { tabId?: string } | undefined): QueryTab | null {
  const tabId = tabArg(args);
  return tabId === null ? null : (queryTabs()?.get(tabId) ?? null);
}

const onQueryTab = (c: { 'tab.type': string | null }): boolean => c['tab.type'] === QUERY_TAB_TYPE;

const tabArg = (args: { tabId?: string } | undefined): string | null =>
  args?.tabId ?? (isQuery(feature?.tabs.active() ?? null) ? (feature?.tabs.active()?.id ?? null) : null);

export default defineFeature({
  id: 'query',
  tabTypes: [
    {
      type: QUERY_TAB_TYPE,
      component: () => import('./components/QueryTab.vue'),
      icon: FileCode,
      title: (tab: TabOf<QueryTabPayload>) => tab.title,
      async canClose(tab) {
        const controller = queryTabs()?.peek(tab.id);
        return controller ? controller.canClose(tab.title) : true;
      },
      async onClose(tab) {
        const tabs = queryTabs();
        const controller = tabs?.get(tab.id);
        if (!tabs || !controller) return;
        await controller.ready;
        await tabs.dispose(tab.id, true);
      },
    },
  ],
  commands: [
    {
      id: 'query.newTab',
      title: 'query.command.newTab',
      category: 'query.category',
      icon: FileCode,
      keybinding: { key: 'Mod+T' },
      when: (c) => c['connection.id'] !== null,
      run: (args: NewTabArgs | undefined) => {
        const tabs = queryTabs();
        return feature && tabs ? openQueryTab(feature, tabs, args ?? {}) : null;
      },
    },
    {
      id: 'query.renameTab',
      title: 'query.command.renameTab',
      category: 'query.category',
      when: (c) => c['tab.type'] === QUERY_TAB_TYPE,
      run: async (args: { tabId?: string; title?: string } | undefined) => {
        const ctx = feature;
        const tabId = tabArg(args);
        if (!ctx || tabId === null) return;
        const tab = ctx.tabs.find((t) => t.id === tabId);
        if (!tab) return;
        const title =
          args?.title ??
          (await ctx.dialogs.prompt({
            title: ctx.i18n.t('query.rename.title'),
            label: ctx.i18n.t('query.rename.label'),
            initial: tab.title,
          }));
        if (title?.trim()) ctx.tabs.update(tabId, { title: title.trim() });
      },
    },
    {
      id: 'query.run',
      title: 'query.command.run',
      category: 'query.category',
      icon: Play,
      keybinding: { key: 'Mod+Enter' },
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.runStatement(),
    },
    {
      id: 'query.runAll',
      title: 'query.command.runAll',
      category: 'query.category',
      icon: ListChecks,
      keybinding: { key: 'Mod+Shift+Enter' },
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.runAll(),
    },
    {
      id: 'query.cancel',
      title: 'query.command.cancel',
      category: 'query.category',
      icon: Square,
      keybinding: { key: 'Mod+.' },
      when: (c) => onQueryTab(c) && c['query.running'],
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.cancel(),
    },
    {
      id: 'query.explain',
      title: 'query.command.explain',
      category: 'query.category',
      icon: Telescope,
      keybinding: { key: 'Mod+Alt+E' },
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.runStatement({ explain: true }),
    },
    {
      id: 'query.format',
      title: 'query.command.format',
      category: 'query.category',
      icon: WandSparkles,
      keybinding: { key: 'Shift+Alt+F' },
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => {
        const tab = target(args);
        if (tab) formatTab(tab);
      },
    },
  ],
  menus: [
    { menu: 'app.file', command: 'query.newTab', group: '1-new' },
    { menu: 'app.query', command: 'query.newTab', group: '1-tab' },
    { menu: 'app.query', command: 'query.renameTab', group: '1-tab' },
    { menu: 'app.query', command: 'query.run', group: '2-run', order: 1 },
    { menu: 'app.query', command: 'query.runAll', group: '2-run', order: 2 },
    { menu: 'app.query', command: 'query.cancel', group: '2-run', order: 3 },
    { menu: 'app.query', command: 'query.explain', group: '2-run', order: 4 },
    { menu: 'app.query', command: 'query.format', group: '3-edit', order: 1 },
  ],
  setup(ctx) {
    feature = ctx;
    const schema = createSchemaCache(ctx.core);
    const closePrompt = createClosePrompt();
    const unmountDialog = mountCloseDialog(ctx, closePrompt);
    const tabs = createQueryTabs({
      ctx,
      settings: useSettingsStore(),
      connections: useConnectionsStore(),
      schema,
      closePrompt,
    });
    // `query.running` follows the active tab (spec 02 §9.2).
    const stopRunning = watchEffect(() => {
      const active = ctx.context.get('tab.id');
      const tab = active === null ? null : tabs.peek(active);
      ctx.context.set('query.running', tab?.running.value ?? false);
    });
    return () => {
      stopRunning();
      unmountDialog();
      schema.dispose();
      void tabs.disposeAll();
      releaseQueryTabs(tabs);
      feature = null;
    };
  },
});
