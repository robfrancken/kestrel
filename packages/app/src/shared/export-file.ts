import type { FeatureContext } from '#app/shell/types';

// Where an export goes (WP 5.9's plans, WP 5.8's diagrams): main's save dialog, which grants the core that one path
// (`grant: true`), so the core's export method writes only what the user picked. A browser has no such dialog: a
// prompt asks for the path, and the mock core keeps the file in memory.

export interface ExportPathOptions {
  /** The dialog's or the prompt's title. */
  title: string;
  /** The prompt's field label. */
  label: string;
  /** The file name the dialog suggests, e.g. `plan.svg`. */
  name: string;
  /** Without the dot: `svg`. The dialog's filter. */
  extension: string;
  /** The prompt's starting text; the name when absent. */
  initial?: string;
}

/** The path the user picked, or null when they cancelled. */
export async function pickExportPath(
  ctx: Pick<FeatureContext, 'platform' | 'dialogs' | 'i18n'>,
  { title, label, name, extension, initial }: ExportPathOptions,
): Promise<string | null> {
  const path = await ctx.platform.saveFile({
    title,
    defaultPath: name,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    grant: true,
  });
  if (path !== null || ctx.platform.isElectron) return path;
  const confirmLabel = ctx.i18n.t('shell.dialog.export');
  return (await ctx.dialogs.prompt({ title, label, initial: initial ?? name, confirmLabel }))?.trim() || null;
}
