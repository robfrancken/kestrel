import { FolderOpen, FolderSearch, History, RotateCcw, Save, Clipboard } from '@lucide/vue';
import { isSuiteError, type SqlFileRead, type TabState } from '@suite/contracts';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { CommandDefinition, FeatureContext, MenuContribution } from '#app/shell/types';
import type { QueryTab, QueryTabPayload } from '../composables/tab-controller';
import { QUERY_TAB_TYPE, type QueryTabs } from '../stores/query-tabs';
import type { QueryFile } from './backing';
import { rememberFolder, resolveDefaultFolder } from './default-folder';
import { fileName, joinPath, platformEol, samePath } from './paths';
import { addRecent, removeRecent, updateRecent } from './recent';
import { textHash } from './text-hash';

// The SQL file commands (database 1.x §6.1): open (⌘O), open recent, save as file (⇧⌘S), reveal in folder, copy path
// and revert; query.save routes a file tab to its file (feature.ts). Paths come only from the native dialogs, the
// recent list and restored tabs; in a browser (the mock core, no native dialogs) a prompt asks for one (§6.4).

export interface FileCommandDeps {
  feature(): FeatureContext | null;
  tabs(): QueryTabs | null;
  /** The query tab a command acts on: the one in its args, or the active one. */
  target(args: { tabId?: string } | undefined): QueryTab | null;
  /** Opens a query tab (feature.ts openQueryTab), replacing `replaceId` when given. */
  openTab(
    ctx: FeatureContext,
    tabs: QueryTabs,
    args: { sql: string; title: string; file: QueryFile; replaceId?: string },
  ): Promise<string>;
  /** Shows the recent files list. */
  showRecent(): void;
}

const SQL_EXTENSION = '.sql';

const fileOf = (tab: TabState): QueryFile | undefined => (tab.payload as Partial<QueryTabPayload>).file;

/** A file read, as the payload keeps it. */
export const backingOf = (read: SqlFileRead): QueryFile => ({
  path: read.path,
  diskHash: read.hash,
  baseline: textHash(read.text),
  encoding: read.encoding,
  eol: read.eol,
  modified: false,
});

/** Whether any of the window's tabs is backed by a file, for the file commands' `when`. */
export const anyFileTab = (): boolean =>
  useWorkspaceStore().connections.some((bucket) => bucket.tabs.some((tab) => fileOf(tab) !== undefined));

/** Recent files and the last folder, after a file is opened or saved; failures only cost the convenience. */
export function rememberFile(ctx: FeatureContext, path: string): void {
  const platform = ctx.platform.platform;
  const projectId = useWorkspaceStore().activeProject?.projectId ?? null;
  void updateRecent(ctx.core, (list) => addRecent(list, path, new Date().toISOString(), platform)).catch(
    () => undefined,
  );
  void rememberFolder(ctx.core, path, projectId).catch(() => undefined);
}

function dialogFilters(ctx: FeatureContext) {
  return [
    { name: ctx.i18n.t('query.file.filter.sql'), extensions: ['sql'] },
    { name: ctx.i18n.t('query.file.filter.all'), extensions: ['*'] },
  ];
}

const defaultFolderFor = (ctx: FeatureContext, tab: QueryTab | null): Promise<string | undefined> =>
  resolveDefaultFolder(
    ctx.core,
    tab?.file.current()?.path ?? null,
    useWorkspaceStore().activeProject?.projectId ?? null,
  ).catch(() => undefined);

/** The files to open: the native dialog's (several at once), or one typed in a prompt in a browser. */
async function pickFiles(ctx: FeatureContext, folder: string | undefined): Promise<string[] | null> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  if (ctx.platform.isElectron)
    return ctx.platform.openFile({
      title: t('query.file.open.title'),
      filters: dialogFilters(ctx),
      multiple: true,
      ...(folder === undefined ? {} : { defaultPath: folder }),
    });
  const typed = await ctx.dialogs.prompt({
    title: t('query.file.open.title'),
    label: t('query.file.open.label'),
    initial: folder === undefined ? '' : joinPath(folder, '', ctx.platform.platform),
  });
  return typed?.trim() ? [typed.trim()] : null;
}

/** The active tab when it is an empty untitled query tab, which an opened file replaces. */
function emptyUntitled(ctx: FeatureContext, tabs: QueryTabs): string | undefined {
  const active = ctx.tabs.active();
  if (active?.type !== QUERY_TAB_TYPE) return undefined;
  const payload = active.payload as Partial<QueryTabPayload>;
  if (payload.file !== undefined || (payload.savedQueryId ?? null) !== null) return undefined;
  const controller = tabs.peek(active.id);
  return controller?.loaded.value && controller.text.value === '' ? active.id : undefined;
}

function readFailed(ctx: FeatureContext, path: string, error: unknown): void {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  if (isSuiteError(error) && error.code === 'NOT_FOUND') {
    // A recent file that is gone leaves the list.
    void updateRecent(ctx.core, (list) => removeRecent(list, path, ctx.platform.platform)).catch(
      () => undefined,
    );
    ctx.toasts.show({ kind: 'warning', title: t('query.file.toast.gone', { name: fileName(path) }) });
    return;
  }
  const reason = isSuiteError(error) ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
  ctx.toasts.show({
    kind: 'error',
    title: t('query.file.toast.readFailed', { name: fileName(path) }),
    description:
      typeof reason === 'string'
        ? t(`query.file.invalid.${reason}`)
        : isSuiteError(error) || error instanceof Error
          ? error.message
          : String(error),
  });
}

/**
 * Opens files in query tabs, one tab per file: a file already open in this connection's tabs is focused; the first
 * new one replaces the active tab when that is an empty untitled query tab. Returns the last tab shown.
 */
export async function openFiles(
  ctx: FeatureContext,
  tabs: QueryTabs,
  deps: Pick<FileCommandDeps, 'openTab'>,
  paths: readonly string[],
): Promise<string | null> {
  const platform = ctx.platform.platform;
  let replaceId = emptyUntitled(ctx, tabs);
  let shown: string | null = null;
  for (const path of paths) {
    let read: SqlFileRead;
    try {
      read = await ctx.core.sqlFiles.read({ path });
    } catch (error) {
      readFailed(ctx, path, error);
      continue;
    }
    const open = ctx.tabs.find(
      (tab) => tab.type === QUERY_TAB_TYPE && samePath(fileOf(tab)?.path ?? '', read.path, platform),
    );
    if (open) {
      ctx.tabs.open(open, { replaceId: open.id });
      shown = open.id;
    } else {
      shown = await deps.openTab(ctx, tabs, {
        sql: read.text,
        title: fileName(read.path),
        file: backingOf(read),
        ...(replaceId === undefined ? {} : { replaceId }),
      });
      replaceId = undefined;
    }
    rememberFile(ctx, read.path);
  }
  return shown;
}

/** A file name from the tab's title: characters no file system takes become `-`; `.sql` is added. */
function suggestedName(title: string): string {
  const safe = title.replace(/[\\/:*?"<>|\p{Cc}]/gu, '-').trim() || 'query';
  return safe.toLowerCase().endsWith(SQL_EXTENSION) ? safe : `${safe}${SQL_EXTENSION}`;
}

/**
 * Save as file (⇧⌘S): the native save dialog (which asks before replacing a file, so the write replaces whatever is
 * there), or in a browser a prompt (which creates only, and asks before replacing). The tab becomes a file tab; a
 * saved query it came from is left as it is. New files are UTF-8 with the platform's line endings.
 */
export async function saveFileAs(
  ctx: FeatureContext,
  tab: QueryTab,
  path?: string,
): Promise<QueryFile | null> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const platform = ctx.platform.platform;
  const current = tab.file.current();
  const title = ctx.tabs.find((candidate) => candidate.id === tab.id)?.title ?? '';
  let target = path ?? null;
  let expect: 'new' | 'any' = 'new';
  if (target === null) {
    const folder = await defaultFolderFor(ctx, tab);
    const name = current ? fileName(current.path) : suggestedName(title);
    const suggested = folder === undefined ? name : joinPath(folder, name, platform);
    if (ctx.platform.isElectron) {
      target = await ctx.platform.saveFile({
        title: t('query.file.saveAs.title'),
        defaultPath: suggested,
        filters: dialogFilters(ctx),
      });
      expect = 'any';
    } else
      target =
        (
          await ctx.dialogs.prompt({
            title: t('query.file.saveAs.title'),
            label: t('query.file.saveAs.label'),
            initial: suggested,
          })
        )?.trim() || null;
  }
  if (!target) return null;
  const format = current
    ? { encoding: current.encoding, eol: current.eol }
    : { encoding: 'utf8' as const, eol: platformEol(platform) };
  let outcome = await tab.file.saveAs({ path: target, ...format }, expect);
  if (outcome === 'exists') {
    const replace = await ctx.dialogs.confirm({
      title: t('query.file.replace.title'),
      message: t('query.file.replace.message', { name: fileName(target) }),
      confirmLabel: t('query.file.replace.confirm'),
      destructive: true,
    });
    if (!replace) return null;
    outcome = await tab.file.saveAs({ path: target, ...format }, 'any');
  }
  if (outcome !== 'saved') return null;
  const saved = tab.file.current();
  if (saved === null) return null;
  // One backing: the file now; the tab's title follows it.
  ctx.tabs.update(tab.id, { title: fileName(saved.path), payload: { ...tab.payload(), savedQueryId: null } });
  return saved;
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
        return paths ? openFiles(ctx, tabs, deps, paths) : null;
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

const onFileTab = (c: { target?: { tabId?: string } }): boolean => {
  const tabId = c.target?.tabId;
  if (tabId === undefined) return false;
  const tab = useWorkspaceStore().tabs.find((candidate) => candidate.id === tabId);
  return tab !== undefined && fileOf(tab) !== undefined;
};
const tabArgs = (c: { target?: { tabId?: string } }) => ({ tabId: c.target?.tabId });

export const FILE_MENUS: MenuContribution[] = [
  { menu: 'app.file', command: 'query.openFile', group: '2-file', order: 1 },
  { menu: 'app.file', command: 'query.openRecentFile', group: '2-file', order: 2 },
  { menu: 'app.file', command: 'query.save', group: '3-save', order: 1 },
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
