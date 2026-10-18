import {
  Download,
  FileCode,
  History,
  ListChecks,
  Play,
  Redo2,
  Replace,
  Save,
  Search,
  Square,
  Telescope,
  Undo2,
  WandSparkles,
} from '@lucide/vue';
import type { KeybindingSpec, TabState } from '@suite/contracts';
import { statementAt } from '@suite/sql-tools';
import { v7 as uuidv7 } from 'uuid';
import { createApp, watchEffect, type Component } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { defineFeature, type CommandDefinition, type FeatureContext, type TabOf } from '#app/shell/types';
import { createClosePrompt, type ClosePrompt } from './composables/close-prompt';
import {
  findHistoryEntry,
  findSavedQuery,
  isQueryable,
  objectQueryArgs,
  saveTab,
} from './composables/entry-points';
import { EDITOR_KEY_COMMANDS } from './composables/editor-keys';
import { commitEditsCommand, pasteAsNewRowsCommand } from './editing/commands';
import { disposeAllResultEditing } from './editing/use-result-editing';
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

/** The SQL a query export streams: the selection, else the statement at the cursor (as running a statement does). */
function exportSql(tab: QueryTab): string | null {
  const text = tab.text.value;
  const selection = tab.selection.value;
  if (selection && selection.to > selection.from) return text.slice(selection.from, selection.to);
  return statementAt(text, tab.cursor.value, tab.dialect())?.text ?? null;
}

/** A command for one of the editor's own keys: the editor handles the key; the palette runs it on the tab's editor. */
function editorCommand(
  id: string,
  keybinding: KeybindingSpec,
  icon?: Component,
): CommandDefinition<{ tabId?: string } | undefined> {
  return {
    id,
    title: `query.command.${id.slice('query.'.length)}`,
    category: 'query.category',
    ...(icon ? { icon } : {}),
    keybinding,
    editorKey: true,
    when: onQueryTab,
    run: (args) => {
      const editorId = EDITOR_KEY_COMMANDS[id];
      if (editorId) target(args)?.editor.value?.exec(editorId);
    },
  };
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
      id: 'query.openSaved',
      title: 'query.command.openSaved',
      category: 'query.category',
      icon: FileCode,
      when: (c) => c['connection.id'] !== null,
      run: async (args: { savedQueryId?: string } | undefined) => {
        const ctx = feature;
        const tabs = queryTabs();
        if (!ctx || !tabs) return null;
        // Without an id, show the saved-queries panel when it exists.
        if (!args?.savedQueryId) {
          if (ctx.commands.exists('savedQueries.show')) await ctx.commands.execute('savedQueries.show');
          return null;
        }
        const saved = await findSavedQuery(ctx, args.savedQueryId);
        if (!saved) {
          ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('query.save.notFound') });
          return null;
        }
        const open = ctx.tabs.find(
          (t) =>
            t.type === QUERY_TAB_TYPE && (t.payload as Partial<QueryTabPayload>).savedQueryId === saved.id,
        );
        if (open) {
          ctx.tabs.open(open, { replaceId: open.id });
          return open.id;
        }
        return openQueryTab(ctx, tabs, {
          sql: saved.sql,
          title: saved.name,
          savedQueryId: saved.id,
          ...(saved.connectionId ? { connectionId: saved.connectionId } : {}),
        });
      },
    },
    {
      id: 'query.openHistoryEntry',
      title: 'query.command.openHistoryEntry',
      category: 'query.category',
      icon: History,
      when: (c) => c['connection.id'] !== null,
      run: async (args: { historyId?: string } | undefined) => {
        const ctx = feature;
        const tabs = queryTabs();
        if (!ctx || !tabs) return null;
        if (!args?.historyId) {
          if (ctx.commands.exists('history.show')) await ctx.commands.execute('history.show');
          return null;
        }
        const entry = await findHistoryEntry(ctx, args.historyId);
        if (!entry) {
          ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('query.history.notFound') });
          return null;
        }
        return openQueryTab(ctx, tabs, { sql: entry.sql, connectionId: entry.connectionId });
      },
    },
    // Before query.save: Mod+S reviews pending result edits when there are any (WP 3.1).
    commitEditsCommand(target),
    pasteAsNewRowsCommand(target),
    {
      id: 'query.save',
      title: 'query.command.save',
      category: 'query.category',
      icon: Save,
      keybinding: { key: 'Mod+S' },
      when: onQueryTab,
      run: (args: { tabId?: string; name?: string } | undefined) => {
        const tab = target(args);
        return feature && tab
          ? saveTab(feature, tab, { asNew: false, ...(args?.name ? { name: args.name } : {}) })
          : null;
      },
    },
    {
      id: 'query.saveAs',
      title: 'query.command.saveAs',
      category: 'query.category',
      icon: Save,
      when: onQueryTab,
      run: (args: { tabId?: string; name?: string } | undefined) => {
        const tab = target(args);
        return feature && tab
          ? saveTab(feature, tab, { asNew: true, ...(args?.name ? { name: args.name } : {}) })
          : null;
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
      run: async (args: { tabId?: string } | undefined) => {
        const tab = target(args);
        if (!tab) return;
        // Loaded on first use: the formatter (sql-formatter) is about 200 KB the start-up chunk doesn't need (#62).
        const { formatTab } = await import('./composables/format');
        formatTab(tab);
      },
    },
    {
      id: 'query.export',
      title: 'query.command.export',
      category: 'query.category',
      icon: Download,
      when: (c) => onQueryTab(c) && c.commandExists('transfer.export'),
      run: async (args: { tabId?: string } | undefined) => {
        const tab = target(args);
        if (!feature || !tab) return;
        const sql = exportSql(tab);
        if (!sql?.trim()) {
          feature.toasts.show({ kind: 'error', title: feature.i18n.t('query.editor.noStatement') });
          return;
        }
        const database = tab.session.value?.database ?? null;
        await feature.commands.execute('transfer.export', {
          source: { kind: 'query', connectionId: tab.connectionId, database, sql },
        });
      },
    },
    editorCommand('query.toggleComment', { key: 'Mod+/' }),
    editorCommand('query.find', { key: 'Mod+F' }, Search),
    editorCommand('query.replace', { key: 'Ctrl+H', mac: 'Mod+Alt+F' }, Replace),
    editorCommand('query.addNextOccurrence', { key: 'Mod+D' }),
    editorCommand('query.undo', { key: 'Mod+Z' }, Undo2),
    editorCommand('query.redo', { key: 'Mod+Y', mac: 'Mod+Shift+Z' }, Redo2),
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
    { menu: 'app.query', command: 'query.toggleComment', group: '3-edit', order: 2 },
    { menu: 'app.edit', command: 'query.pasteAsNewRows', group: '4-paste', when: onQueryTab },
    { menu: 'app.edit', command: 'query.find', group: '5-find', order: 1 },
    { menu: 'app.edit', command: 'query.replace', group: '5-find', order: 2 },
    { menu: 'app.edit', command: 'query.addNextOccurrence', group: '5-find', order: 3 },
    { menu: 'app.query', command: 'query.save', group: '4-save', order: 1 },
    { menu: 'app.query', command: 'query.saveAs', group: '4-save', order: 2 },
    { menu: 'app.query', command: 'query.commitEdits', group: '4-save', order: 4 },
    { menu: 'app.query', command: 'query.export', group: '4-save', order: 3 },
    {
      menu: 'app.query',
      command: 'query.openSaved',
      group: '5-open',
      order: 1,
      when: (c) => c.commandExists('savedQueries.show'),
    },
    {
      menu: 'app.query',
      command: 'query.openHistoryEntry',
      group: '5-open',
      order: 2,
      when: (c) => c.commandExists('history.show'),
    },
    {
      menu: 'objectContext',
      command: 'query.newTab',
      title: 'query.menu.newQuery',
      group: '1-query',
      order: 1,
      args: (c) => objectQueryArgs(c, false),
      when: (c) => isQueryable(c.target?.ref),
    },
    {
      menu: 'objectContext',
      command: 'query.newTab',
      title: 'query.menu.openInNewTab',
      group: '1-query',
      order: 2,
      args: (c) => objectQueryArgs(c, true),
      when: (c) => isQueryable(c.target?.ref),
    },
  ],
  setup(ctx) {
    feature = ctx;
    const schema = createSchemaCache(ctx.core);
    // The dialog's app is mounted the first time a tab closes mid-transaction, not at startup.
    let unmountDialog: (() => void) | null = null;
    const closePrompt: ClosePrompt = createClosePrompt(() => {
      unmountDialog ??= mountCloseDialog(ctx, closePrompt);
    });
    const tabs = createQueryTabs({
      ctx,
      settings: useSettingsStore(),
      connections: useConnectionsStore(),
      schema,
      closePrompt,
    });
    // `query.running` follows the active tab (spec 02 §9.2).
    const stopRunning = watchEffect(() => {
      void tabs.revision.value;
      const active = ctx.context.get('tab.id');
      const tab = active === null ? null : tabs.peek(active);
      ctx.context.set('query.running', tab?.running.value ?? false);
    });
    return () => {
      stopRunning();
      unmountDialog?.();
      schema.dispose();
      void tabs.disposeAll();
      disposeAllResultEditing();
      releaseQueryTabs(tabs);
      feature = null;
    };
  },
});
