import type { FeatureContext } from '#app/shell/types';

// Paths the user picks for a site (local sites design §4.4 "Path grants", §6.2): the native dialog in the desktop app,
// a typed path in a browser (mock mode has no files to show). A site's folder is granted for purpose `project`, which
// is how sites.detect and sites.create accept it; an export's folder as a `folder` (`grant: true`), which is how
// capture.export accepts it; a picked PHP binary is approved by the core's "Run a program?" box.

async function pickFolder(
  ctx: FeatureContext,
  keys: { title: string; label: string; confirm: string },
  grant: true | 'project',
): Promise<string | null> {
  const title = ctx.i18n.t(keys.title);
  if (ctx.platform.isElectron) return ctx.platform.openDirectory({ title, grant });
  const typed = await ctx.dialogs.prompt({
    title,
    label: ctx.i18n.t(keys.label),
    confirmLabel: ctx.i18n.t(keys.confirm),
  });
  return typed?.trim() || null;
}

export const pickSiteFolder = (ctx: FeatureContext): Promise<string | null> =>
  pickFolder(
    ctx,
    {
      title: 'sites.add.chooseFolderTitle',
      label: 'sites.add.folderPath',
      confirm: 'sites.add.chooseFolderConfirm',
    },
    'project',
  );

export const pickExportFolder = (ctx: FeatureContext): Promise<string | null> =>
  pickFolder(
    ctx,
    {
      title: 'sites.requests.export.title',
      label: 'sites.requests.export.path',
      confirm: 'sites.requests.export.confirm',
    },
    true,
  );

export async function pickPhpBinary(ctx: FeatureContext): Promise<string | null> {
  const title = ctx.i18n.t('sites.siteSettings.choosePhpTitle');
  if (ctx.platform.isElectron) return (await ctx.platform.openFile({ title }))?.[0] ?? null;
  const typed = await ctx.dialogs.prompt({
    title,
    label: ctx.i18n.t('sites.siteSettings.phpPath'),
    confirmLabel: ctx.i18n.t('sites.siteSettings.choosePhpConfirm'),
  });
  return typed?.trim() || null;
}
