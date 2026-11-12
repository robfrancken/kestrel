import { toSuiteError, type Snippet, type SnippetFileRead } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';

// Snippet files (WP 5.13 plan §2.9, SNIP-2). The user picks the file in main's open or save dialog, which grants the
// core that one path (`grant: true`); snippets.readFile and .writeFile do the rest. A browser has no such dialog: a
// prompt asks for the path, and the mock core reads its fixture or keeps the file in memory. A file's text is
// untrusted: the core validates every entry, and nothing in it runs.

type FilesContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;

const FILTERS = [{ name: 'JSON', extensions: ['json'] }];
export const EXPORT_NAME = 'snippets.json';

async function pickPath(ctx: FilesContext, mode: 'open' | 'save'): Promise<string | null> {
  const t = (key: string): string => ctx.i18n.t(key);
  const title = t(mode === 'open' ? 'snippets.import.title' : 'snippets.export.title');
  if (ctx.platform.isElectron)
    return mode === 'open'
      ? ((await ctx.platform.openFile({ title, filters: FILTERS, grant: true }))?.[0] ?? null)
      : ctx.platform.saveFile({ title, defaultPath: EXPORT_NAME, filters: FILTERS, grant: true });
  const path = await ctx.dialogs.prompt({
    title,
    label: t('snippets.file.path'),
    confirmLabel: t(mode === 'save' ? 'snippets.file.export' : 'snippets.file.import'),
    ...(mode === 'save' ? { initial: EXPORT_NAME } : {}),
  });
  return path?.trim() || null;
}

/** Asks for a snippet file and reads it; null when cancelled or unreadable (with a toast). */
export async function readSnippetFile(ctx: FilesContext): Promise<SnippetFileRead | null> {
  const path = await pickPath(ctx, 'open');
  if (!path) return null;
  try {
    return await ctx.core.snippets.readFile({ path });
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('snippets.import.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return null;
  }
}

/** Asks where to save `snippets` and writes them there, without ids or connections. False when cancelled or failed. */
export async function exportSnippets(ctx: FilesContext, snippets: readonly Snippet[]): Promise<boolean> {
  const path = await pickPath(ctx, 'save');
  if (!path) return false;
  try {
    await ctx.core.snippets.writeFile({
      path,
      snippets: snippets.map(({ name, prefix, description, body }) => ({ name, prefix, description, body })),
    });
    ctx.toasts.show({
      kind: 'success',
      title: ctx.i18n.t(snippets.length === 1 ? 'snippets.export.doneOne' : 'snippets.export.doneMany', {
        count: snippets.length,
      }),
    });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('snippets.export.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return false;
  }
}
