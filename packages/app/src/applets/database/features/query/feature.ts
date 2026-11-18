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
import type { ExplainPlan, KeybindingSpec, TabState } from '@suite/contracts';
import type { SqlEditorApi } from '@suite/sql-editor';
import { v7 as uuidv7 } from 'uuid';
import { createApp, watch, watchEffect, type Component } from 'vue';

import { gate } from '#app/shell/gate';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import {
  defineFeature,
  type CloseReason,
  type CommandDefinition,
  type FeatureContext,
  type TabOf,
} from '#app/shell/types';
import { createChoicePrompt, createClosePrompt, type ClosePrompt } from './composables/close-prompt';
import { queryTabClosing } from './composables/closing';
import {
  findHistoryEntry,
  findSavedQuery,
  isQueryable,
  objectQueryArgs,
  saveTab,
} from './composables/entry-points';
import { EDITOR_KEY_COMMANDS } from './composables/editor-keys';
import { createQueryEditorService, NO_QUERY_EDITORS } from './composables/editor-service';
import { handoffCommands } from './composables/handoff';
import { commitEditsCommand, pasteAsNewRowsCommand } from './editing/commands';
import { disposeAllResultEditing } from './editing/use-result-editing';
import { currentStatement } from './composables/run';
import { createSchemaCache } from './composables/schema-provider';
import { switchDatabase } from './composables/session';
import { DEFAULT_PAYLOAD, named, type QueryTab, type QueryTabPayload } from './composables/tab-controller';
import {
  createQueryTabs,
  QUERY_TAB_TYPE,
  queryTabs,
  releaseQueryTabs,
  type QueryTabs,
} from './stores/query-tabs';
import type { QueryFile } from './files/backing';
import { createFileChecks } from './files/checks';
import type { SaveChangesPrompt, SaveChoice } from './files/close';
import { FILE_MENUS, fileCommands } from './files/commands';
import { setFileHome } from './files/home';
import { rememberFile } from './files/open-save';
import { createConnectionParamValues } from './params/memory';
import { createParamsPrompt, type ParamsPrompt } from './params/prompt';
import { seedFromHistory } from './params/seed';
import { createRecentFiles } from './files/recent-dialog';
import { fileTabStatus, fileTabTitle, offerKeptFiles, restoresAlways } from './files/tab-type';

// WP 2.3a: the SQL workspace. Query tabs with durable drafts, running statements with streamed per-statement results,
// messages, sessions and transactions, explain, format, and the entry points history and saved queries call. Code C8b:
// the hand-offs that open SQL from another applet with its plan or at its error (composables/handoff.ts).

export interface NewTabArgs {
  sql?: string;
  connectionId?: string;
  run?: boolean;
  /** The tab's database from the start, as its selector sets it (WP 5.10: a session's own database). */
  database?: string | null;
  /** A plan of `sql` to show in the Plan sub-tab, as it is: nothing plans or runs (WP 5.10: explain.running). */
  plan?: ExplainPlan;
}

let feature: FeatureContext | null = null;
let recentFiles: ReturnType<typeof createRecentFiles> | null = null;

/** An untitled tab's "Query N" in the interface language; a file's name, or the name the user gave, as it is. */
const queryTabTitle = (tab: TabOf<QueryTabPayload>): string =>
  !feature
    ? tab.title
    : tab.payload.file || tab.payload.number === undefined
      ? fileTabTitle(tab, feature.platform.platform, feature.i18n)
      : feature.i18n.t('query.tab.title', { n: tab.payload.number });

/**
 * Mounts one of the feature's dialogs (closing mid-transaction, saving a modified file, recent files) in a small app of
 * its own on <body>; it portals like any overlay. The shell's translate function comes in as the `t` prop.
 */
function mountHost(
  ctx: FeatureContext,
  load: () => Promise<{ default: Component }>,
  props: Record<string, unknown>,
): () => void {
  const el = document.createElement('div');
  el.dataset['testid'] = 'query.host';
  document.body.append(el);
  let app: ReturnType<typeof createApp> | null = null;
  let disposed = false;
  void load().then(({ default: component }) => {
    if (disposed) return;
    app = createApp(component, {
      ...props,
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
      const n = (tab.payload as Partial<QueryTabPayload>).number ?? Number(pattern.exec(tab.title)?.[1] ?? 0);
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
  args: NewTabArgs & { title?: string; savedQueryId?: string | null; file?: QueryFile; replaceId?: string },
): Promise<string> {
  if (args.connectionId) await activate(ctx, args.connectionId);
  const connectionId = useWorkspaceStore().activeConnectionId;
  const number = args.title === undefined ? nextNumber(ctx.i18n) : undefined;
  const payload: QueryTabPayload = {
    ...DEFAULT_PAYLOAD,
    savedQueryId: args.savedQueryId ?? null,
    ...(args.file ? { file: args.file } : {}),
    ...(number === undefined ? {} : { number }),
  };
  const tab: TabState = {
    id: uuidv7(),
    type: QUERY_TAB_TYPE,
    title: args.title ?? ctx.i18n.t('query.tab.title', { n: number }),
    connectionId,
    pinned: false,
    payload,
  };
  // The controller first, so the tab's component finds its text when it mounts.
  const controller = tabs.create(tab, args.sql ?? '');
  if (args.replaceId === undefined) ctx.tabs.open(tab);
  else {
    // The replaced tab (an empty untitled one) goes as if closed, without asking.
    ctx.tabs.open(tab, { replaceId: args.replaceId });
    void tabs.dispose(args.replaceId, true);
  }
  await controller.ready;
  if (args.database !== undefined)
    await switchDatabase(controller.sessionHandle, args.database, {
      toasts: ctx.toasts,
      t: (key, params) => ctx.i18n.t(key, params),
    });
  if (args.plan) controller.planFlow.show({ sql: args.sql ?? '', plan: args.plan });
  if (args.run) void controller.flow.runAll();
  controller.focusEditor();
  return tab.id;
}

/** The query tab a command acts on: the one named in its args, or the active one. */
function target(args: { tabId?: string } | undefined): QueryTab | null {
  const tabId = tabArg(args);
  return tabId === null ? null : (queryTabs()?.get(tabId) ?? null);
}

const onQueryTab = (c: { 'tab.type': string | null }): boolean => c['tab.type'] === QUERY_TAB_TYPE;

/** The SQL a query export streams: the selection, else the statement at the cursor (as running a statement does). */
const exportSql = (tab: QueryTab): string | null =>
  currentStatement(tab.text.value, tab.selection.value, tab.cursor.value, tab.dialect())?.sql ?? null;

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

/** query.save (⌘S): a file tab writes its file; a saved-query tab updates the query; an untitled tab saves one. */
async function saveCommand(args: { tabId?: string; name?: string } | undefined): Promise<unknown> {
  const tab = target(args);
  if (!feature || !tab) return null;
  // :w and :wq read a falsy result as "not saved" (WP 10.3).
  if (tab.file.current() !== null) return (await tab.file.save()) === 'saved' ? tab.file.current() : null;
  return saveTab(feature, tab, { asNew: false, ...(args?.name ? { name: args.name } : {}) });
}

/** The tab's editor once its component has mounted it; null when that takes longer than `timeoutMs`. */
function whenEditor(tab: QueryTab, timeoutMs = 10_000): Promise<SqlEditorApi | null> {
  if (tab.editor.value) return Promise.resolve(tab.editor.value);
  return new Promise((resolve) => {
    const done = (api: SqlEditorApi | null): void => {
      clearTimeout(timer);
      stop();
      resolve(api);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const stop = watch(tab.editor, (api) => {
      if (api) done(api);
    });
  });
}

/**
 * query.insertSnippet (WP 5.13): a snippet's body into the active query tab's editor at the cursor, or into a new tab
 * on the active connection, with the first tab stop selected. The text is only inserted, never run.
 */
async function insertSnippetCommand(body: unknown): Promise<string | null> {
  const ctx = feature;
  const tabs = queryTabs();
  if (!ctx || !tabs || typeof body !== 'string' || body === '') return null;
  let tab = target(undefined);
  if (!tab) {
    if (useWorkspaceStore().activeConnectionId === null) return null;
    tab = tabs.get(await openQueryTab(ctx, tabs, {})) ?? null;
  }
  if (!tab) return null;
  (await whenEditor(tab))?.insertSnippet(body);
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
      title: queryTabTitle,
      titleIsName: (tab: TabOf<QueryTabPayload>) =>
        tab.payload.file !== undefined || tab.payload.number === undefined,
      status: fileTabStatus,
      restoreAlways: restoresAlways,
      async canClose(tab) {
        const controller = queryTabs()?.peek(tab.id);
        return controller ? controller.canClose(tab.title) : true;
      },
      closing(tab: TabOf<QueryTabPayload>, reason: CloseReason) {
        const tabs = queryTabs();
        return feature && tabs ? queryTabClosing(feature, tabs, tab, queryTabTitle(tab), reason) : null;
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
      ...gate([(c) => c['connection.id'] !== null, 'query.whyNot.noConnection']),
      run: (args: NewTabArgs | undefined) => {
        const tabs = queryTabs();
        return feature && tabs ? openQueryTab(feature, tabs, args ?? {}) : null;
      },
    },
    {
      id: 'query.insertSnippet',
      title: 'query.command.insertSnippet',
      category: 'query.category',
      palette: false,
      run: (args: { body?: unknown } | undefined) => insertSnippetCommand(args?.body),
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
            confirmLabel: ctx.i18n.t('query.rename.confirm'),
            initial: tab.title,
          }));
        if (title?.trim())
          ctx.tabs.update(tabId, { title: title.trim(), payload: named(tab.payload as QueryTabPayload) });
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
        const tabId = await openQueryTab(ctx, tabs, { sql: entry.sql, connectionId: entry.connectionId });
        // Its values come back for the next run (WP 5.13, PARAM-4), redacted ones left for the user.
        if (entry.params) tabs.get(tabId)?.params.memory.seed(seedFromHistory(entry.params));
        return tabId;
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
      ...gate([onQueryTab, 'query.whyNot.noQueryTab']),
      run: (args: { tabId?: string; name?: string } | undefined) => saveCommand(args),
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
    ...fileCommands({
      feature: () => feature,
      tabs: queryTabs,
      target,
      openTab: openQueryTab,
      showRecent: () => void recentFiles?.show(),
    }),
    ...handoffCommands({ feature: () => feature, tabs: queryTabs, openTab: openQueryTab }),
    {
      id: 'query.run',
      title: 'query.command.run',
      category: 'query.category',
      icon: Play,
      keybinding: { key: 'Mod+Enter' },
      ...gate([onQueryTab, 'query.whyNot.noQueryTab']),
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.runStatement(),
    },
    {
      id: 'query.runAll',
      title: 'query.command.runAll',
      category: 'query.category',
      icon: ListChecks,
      keybinding: { key: 'Mod+Shift+Enter' },
      ...gate([onQueryTab, 'query.whyNot.noQueryTab']),
      run: (args: { tabId?: string } | undefined) => target(args)?.flow.runAll(),
    },
    {
      id: 'query.cancel',
      title: 'query.command.cancel',
      category: 'query.category',
      icon: Square,
      keybinding: { key: 'Mod+.' },
      ...gate(
        [onQueryTab, 'query.whyNot.noQueryTab'],
        [(c) => c['query.running'], 'query.whyNot.notRunning'],
      ),
      run: (args: { tabId?: string } | undefined) => {
        const tab = target(args);
        tab?.planFlow.cancel();
        return tab?.flow.cancel();
      },
    },
    // WP 5.9 (plan Q3): ⌥⌘E and the toolbar's Explain show the visual plan; ANALYZE only when a caller asks for it.
    {
      id: 'query.explainVisual',
      title: 'query.command.explainVisual',
      category: 'query.category',
      icon: Telescope,
      keybinding: { key: 'Mod+Alt+E' },
      when: onQueryTab,
      run: (args: { tabId?: string; analyze?: boolean } | undefined) => {
        const tab = target(args);
        // explain.plan takes no parameters (WP 5.13, Q7): the text Explain asks for their values.
        const statement =
          tab && currentStatement(tab.text.value, tab.selection.value, tab.cursor.value, tab.dialect());
        if (tab && statement && tab.params.find(statement.sql).length > 0) {
          feature?.toasts.show({ kind: 'info', title: feature.i18n.t('query.params.noVisualExplain') });
          return;
        }
        return tab?.planFlow.explain({ analyze: args?.analyze === true });
      },
    },
    {
      // WP 5.15: opens a result view another feature contributes (`resultViews`) as a sub-tab of the query tab, for the
      // result `resultId` names when the tab holds it. Other features run it, so it isn't in the palette.
      id: 'query.showResultView',
      title: 'query.command.showResultView',
      category: 'query.category',
      palette: false,
      run: (args: { view?: unknown; tabId?: string; resultId?: unknown } | undefined) => {
        if (typeof args?.view !== 'string') return;
        const resultId = typeof args.resultId === 'string' ? args.resultId : undefined;
        target(args)?.resultViews.show(args.view, resultId);
      },
    },
    {
      id: 'query.explain',
      title: 'query.command.explain',
      category: 'query.category',
      icon: Telescope,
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
    { menu: 'app.query', command: 'query.explainVisual', group: '2-run', order: 4 },
    { menu: 'app.query', command: 'query.explain', group: '2-run', order: 5 },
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
    ...FILE_MENUS,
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
  settingsSections: [
    // WP 5.13: which placeholder styles are parameters (query.parameterStyles).
    {
      id: 'queryParams',
      title: 'query.params.settings.title',
      order: 44,
      keys: ['query.parameterStyles'],
      component: () => import('./params/components/ParamStylesSection.vue'),
    },
    {
      id: 'explain',
      title: 'query.plan.settings.title',
      order: 45,
      keys: ['explain.layout', 'explain.widthBy', 'explain.estimateMissFactor'],
    },
  ],
  setup(ctx) {
    feature = ctx;
    const schema = createSchemaCache(ctx.core);
    // The dialogs' apps are mounted the first time they are needed, not at startup.
    let unmountDialog: (() => void) | null = null;
    const closePrompt: ClosePrompt = createClosePrompt(() => {
      unmountDialog ??= mountHost(ctx, () => import('./components/CloseTransactionDialog.vue'), {
        prompt: closePrompt,
      });
    });
    let unmountParamsDialog: (() => void) | null = null;
    const paramsPrompt: ParamsPrompt = createParamsPrompt(() => {
      unmountParamsDialog ??= mountHost(ctx, () => import('./params/components/ParamsDialog.vue'), {
        prompt: paramsPrompt,
      });
    });
    let unmountSaveDialog: (() => void) | null = null;
    const savePrompt: SaveChangesPrompt = createChoicePrompt<SaveChoice>(() => {
      unmountSaveDialog ??= mountHost(ctx, () => import('./files/components/SaveChangesDialog.vue'), {
        prompt: savePrompt,
      });
    });
    let unmountRecent: (() => void) | null = null;
    const recent = createRecentFiles(ctx, () => {
      unmountRecent ??= mountHost(ctx, () => import('./files/components/RecentFilesDialog.vue'), {
        state: recent,
      });
    });
    recentFiles = recent;
    const tabs = createQueryTabs({
      ctx,
      settings: useSettingsStore(),
      connections: useConnectionsStore(),
      schema,
      closePrompt,
      paramsPrompt,
      paramValues: createConnectionParamValues({
        get: (key) => ctx.core.uiState.get({ key }).then((answer) => answer.value),
        set: (key, value) => ctx.core.uiState.set({ key, value }).then(() => undefined),
      }),
      files: { prompt: savePrompt, remember: (path) => rememberFile(ctx, path) },
    });
    // The tabs on screen, for the AI assistant (WP 5.17 plan §3.7.1).
    ctx.services.register(
      'queryEditor',
      createQueryEditorService({ peek: (tabId) => tabs.peek(tabId), active: () => ctx.tabs.active() }),
    );
    // `query.running` follows the active tab (spec 02 §9.2).
    const stopRunning = watchEffect(() => {
      void tabs.revision.value;
      const active = ctx.context.get('tab.id');
      const tab = active === null ? null : tabs.peek(active);
      ctx.context.set('query.running', tab?.running.value ?? false);
    });
    // Outside changes to SQL files (database 1.x §6.3): every file tab when the window gains focus, a file tab when it
    // becomes active.
    const checks = createFileChecks(ctx.core, () => tabs.all());
    const stopChecks = watch(
      () => ctx.context.get('tab.id'),
      (active) => {
        const tab = active === null ? null : tabs.peek(active);
        if (tab?.file.current()) void checks.check([tab]).catch(() => undefined);
      },
    );
    void ctx.core.app
      .info()
      .then((info) => setFileHome(info.homeDir))
      .catch(() => undefined);
    // Features start before the app mounts its toaster, which drops toasts shown earlier: offer once it's there.
    const offer = setTimeout(() =>
      offerKeptFiles(ctx, (connectionId) =>
        ctx.commands.exists('connections.open')
          ? ctx.commands.execute('connections.open', { connectionId })
          : activate(ctx, connectionId),
      ),
    );
    return () => {
      ctx.services.register('queryEditor', NO_QUERY_EDITORS);
      clearTimeout(offer);
      stopRunning();
      stopChecks();
      checks.dispose();
      unmountDialog?.();
      unmountParamsDialog?.();
      unmountSaveDialog?.();
      unmountRecent?.();
      schema.dispose();
      void tabs.disposeAll();
      disposeAllResultEditing();
      releaseQueryTabs(tabs);
      recentFiles = null;
      feature = null;
    };
  },
});
