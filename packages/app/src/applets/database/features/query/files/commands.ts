import { Clipboard, FolderOpen, FolderSearch, History, RotateCcw, Save } from '@lucide/vue';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { CommandDefinition, FeatureContext, MenuContribution } from '#app/shell/types';
import type { QueryTab } from '../composables/tab-controller';
import { QUERY_TAB_TYPE, type QueryTabs } from '../stores/query-tabs';
import {
  anyFileTab,
  defaultFolderFor,
  fileOf,
  openFiles,
  pickFiles,
  saveFileAs,
  type OpenTab,
} from './open-save';
import { fileName } from './paths';

// The SQL file commands (database 1.x §6.1): open (⌘O), open recent, save as file (⇧⌘S), reveal in folder, copy path
// and revert; query.save routes a file tab to its file (feature.ts). The work is in open-save.ts.

export interface FileCommandDeps {
  feature(): FeatureContext | null;
  tabs(): QueryTabs | null;
  /** The query tab a command acts on: the one in its args, or the active one. */
  target(args: { tabId?: string } | undefined): QueryTab | null;
  openTab: OpenTab;
  /** Shows the recent files list. */
  showRecent(): void;
}

/** The file commands, after query.save in the feature's list. */
export function fileCommands(deps: FileCommandDeps): CommandDefinition<never>[] {
  const withFile = (
    args: { tabId?: string } | undefined,
  ): { ctx: FeatureContext; tab: QueryTab; path: string } | null => {
    const ctx = deps.feature();
    const tab = deps.target(args);
    const path = tab?.file.current()?.path;
    return ctx && tab && path !== undefined ? { ctx, tab, path } : null;
  };
  // Tab context menus run these for tabs that may not be the active one, so `when` asks for any file tab.
  const fileWhen = (c: { 'connection.id': string | null }): boolean =>
    c['connection.id'] !== null && anyFileTab();
  const commands: CommandDefinition<{ tabId?: string; path?: string } | undefined>[] = [
    {
      id: 'query.openFile',
      title: 'query.command.openFile',
      category: 'query.category',
      icon: FolderOpen,
      keybinding: { key: 'Mod+O' },
      when: (c) => c['connection.id'] !== null,
      run: async (args) => {
        const ctx = deps.feature();
        const tabs = deps.tabs();
        if (!ctx || !tabs) return null;
        const active = ctx.tabs.active();
        const paths = args?.path
          ? [args.path]
          : await pickFiles(ctx, await defaultFolderFor(ctx, active ? tabs.peek(active.id) : null));
        return paths ? openFiles(ctx, tabs, deps.openTab, paths) : null;
      },
    },
    {
      id: 'query.openRecentFile',
      title: 'query.command.openRecentFile',
      category: 'query.category',
      icon: History,
      when: (c) => c['connection.id'] !== null,
      run: () => deps.showRecent(),
    },
    {
      id: 'query.saveFileAs',
      title: 'query.command.saveFileAs',
      category: 'query.category',
      icon: Save,
      keybinding: { key: 'Mod+Shift+S' },
      when: (c) => c['connection.id'] !== null && c['tab.type'] === QUERY_TAB_TYPE,
      run: (args) => {
        const ctx = deps.feature();
        const tab = deps.target(args);
        return ctx && tab ? saveFileAs(ctx, tab, args?.path) : null;
      },
    },
    {
      id: 'query.revealFile',
      title: 'query.command.revealFile',
      category: 'query.category',
      icon: FolderSearch,
      when: fileWhen,
      run: (args) => {
        const found = withFile(args);
        found?.ctx.platform.showItemInFolder(found.path);
      },
    },
    {
      id: 'query.copyFilePath',
      title: 'query.command.copyFilePath',
      category: 'query.category',
      icon: Clipboard,
      when: fileWhen,
      run: async (args) => {
        const found = withFile(args);
        if (!found) return;
        await found.ctx.platform.clipboard.writeText(found.path);
        found.ctx.toasts.show({ kind: 'success', title: found.ctx.i18n.t('query.file.toast.copied') });
      },
    },
    {
      id: 'query.revertFile',
      title: 'query.command.revertFile',
      category: 'query.category',
      icon: RotateCcw,
      when: fileWhen,
      run: async (args) => {
        const found = withFile(args);
        if (!found) return false;
        const { ctx, tab, path } = found;
        if (tab.file.modified.value) {
          const confirmed = await ctx.dialogs.confirm({
            title: ctx.i18n.t('query.file.revert.title'),
            message: ctx.i18n.t('query.file.revert.message', { name: fileName(path) }),
            confirmLabel: ctx.i18n.t('query.file.revert.confirm'),
            destructive: true,
          });
          if (!confirmed) return false;
        }
        return tab.file.reload();
      },
    },
  ];
  return commands;
}

/** Whether the tab is a SQL file's. */
const isFileTab = (tabId: string | null | undefined): boolean => {
  if (tabId === null || tabId === undefined) return false;
  const tab = useWorkspaceStore().tabs.find((candidate) => candidate.id === tabId);
  return tab !== undefined && fileOf(tab) !== undefined;
};
const onFileTab = (c: { target?: { tabId?: string } }): boolean => isFileTab(c.target?.tabId);
const tabArgs = (c: { target?: { tabId?: string } }) => ({ tabId: c.target?.tabId });

export const FILE_MENUS: MenuContribution[] = [
  { menu: 'app.file', command: 'query.openFile', group: '2-file', order: 1 },
  { menu: 'app.file', command: 'query.openRecentFile', group: '2-file', order: 2 },
  // File → Save names what it saves (hunt 5, design question 11): the file on a SQL file's tab, else the query.
  {
    menu: 'app.file',
    command: 'query.save',
    group: '3-save',
    order: 1,
    when: (c) => !isFileTab(c['tab.id']),
  },
  {
    menu: 'app.file',
    command: 'query.save',
    title: 'query.command.saveFile',
    group: '3-save',
    order: 1,
    when: (c) => isFileTab(c['tab.id']),
  },
  { menu: 'app.file', command: 'query.saveFileAs', group: '3-save', order: 2 },
  { menu: 'app.file', command: 'query.revealFile', group: '4-file', order: 1 },
  { menu: 'app.file', command: 'query.copyFilePath', group: '4-file', order: 2 },
  { menu: 'app.file', command: 'query.revertFile', group: '4-file', order: 3 },
  {
    menu: 'tabContext',
    command: 'query.revealFile',
    group: '1-file',
    order: 1,
    when: onFileTab,
    args: tabArgs,
  },
  {
    menu: 'tabContext',
    command: 'query.copyFilePath',
    group: '1-file',
    order: 2,
    when: onFileTab,
    args: tabArgs,
  },
  {
    menu: 'tabContext',
    command: 'query.revertFile',
    group: '1-file',
    order: 3,
    when: onFileTab,
    args: tabArgs,
  },
];
