import { FileCode } from '@lucide/vue';
import type { TabState } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { useConnectionsStore } from '../../../../shell/stores/connections';
import { useSettingsStore } from '../../../../shell/stores/settings';
import { useWorkspaceStore } from '../../../../shell/stores/workspace';
import { defineFeature, type FeatureContext, type TabOf } from '../../../../shell/types';
import { DEFAULT_PAYLOAD, type QueryTabPayload } from './composables/tab-controller';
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
  return tab.id;
}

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
  ],
  menus: [
    { menu: 'app.file', command: 'query.newTab', group: '1-new' },
    { menu: 'app.query', command: 'query.newTab', group: '1-tab' },
    { menu: 'app.query', command: 'query.renameTab', group: '1-tab' },
  ],
  setup(ctx) {
    feature = ctx;
    const tabs = createQueryTabs({ ctx, settings: useSettingsStore(), connections: useConnectionsStore() });
    return () => {
      void tabs.disposeAll();
      releaseQueryTabs(tabs);
      feature = null;
    };
  },
});
