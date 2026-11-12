import { isSuiteError, SQL_FILE_FORGET_KEEP_MAX, type SqlFileRead, type TabState } from '@suite/contracts';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import type { QueryTab, QueryTabPayload } from '../composables/tab-controller';
import { QUERY_TAB_TYPE, type QueryTabs } from '../stores/query-tabs';
import type { QueryFile } from './backing';
import { rememberFolder, resolveDefaultFolder } from './default-folder';
import { fileName, joinPath, platformEol, samePath } from './paths';
import { addRecent, removeRecent, updateRecent } from './recent';
import { textHash } from './text-hash';

// Opening and saving SQL files (database 1.x §6.1) for the commands in commands.ts. Paths come only from the native
// dialogs, the recent list and restored tabs; in a browser (the mock core, no native dialogs) a prompt asks for one
// (§6.4).

/** Opens a query tab (feature.ts openQueryTab), replacing `replaceId` when given. */
export type OpenTab = (
  ctx: FeatureContext,
  tabs: QueryTabs,
  args: { sql: string; title: string; file: QueryFile; replaceId?: string },
) => Promise<string>;

const SQL_EXTENSION = '.sql';

export const fileOf = (tab: TabState): QueryFile | undefined =>
  (tab.payload as Partial<QueryTabPayload>).file;

/** A file read, as the payload keeps it. */
export const backingOf = (read: SqlFileRead): QueryFile => ({
  path: read.path,
  diskHash: read.hash,
  baseline: textHash(read.text),
  encoding: read.encoding,
  eol: read.eol,
  modified: false,
});

/** The files the window's tabs are backed by, once each, as sqlFiles.forget keeps them. */
export const openFilePaths = (): string[] =>
  [
    ...new Set(
      useWorkspaceStore().connections.flatMap((bucket) =>
        bucket.tabs.flatMap((tab) => {
          const file = fileOf(tab);
          return file === undefined ? [] : [file.path];
        }),
      ),
    ),
  ].slice(0, SQL_FILE_FORGET_KEEP_MAX);

/**
 * Saves the window's layout now, not after the shell's debounce: Clear recent files, in any window, has the core keep
 * the files in every window's saved layout (sqlFiles.forget), so a tab that gains a file must be in it at once (ROB-98).
 * The change also schedules the shell's own save, which retries until it lands.
 */
function saveLayoutNow(ctx: FeatureContext): void {
  void ctx.core.workspace.save({ state: useWorkspaceStore().snapshot() }).catch(() => undefined);
}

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

export const defaultFolderFor = (ctx: FeatureContext, tab: QueryTab | null): Promise<string | undefined> =>
  resolveDefaultFolder(
    ctx.core,
    tab?.file.current()?.path ?? null,
    useWorkspaceStore().activeProject?.projectId ?? null,
  ).catch(() => undefined);

/** The files to open: the native dialog's (several at once), or one typed in a prompt in a browser. */
export async function pickFiles(ctx: FeatureContext, folder: string | undefined): Promise<string[] | null> {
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
    confirmLabel: t('query.file.open.confirm'),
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
  openTab: OpenTab,
  paths: readonly string[],
): Promise<string | null> {
  const platform = ctx.platform.platform;
  let replaceId = emptyUntitled(ctx, tabs);
  let shown: string | null = null;
  let added = false;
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
      shown = await openTab(ctx, tabs, {
        sql: read.text,
        title: fileName(read.path),
        file: backingOf(read),
        ...(replaceId === undefined ? {} : { replaceId }),
      });
      replaceId = undefined;
      added = true;
    }
    rememberFile(ctx, read.path);
  }
  if (added) saveLayoutNow(ctx);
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
            confirmLabel: t('query.file.saveAs.confirm'),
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
  saveLayoutNow(ctx);
  return saved;
}
