import type { FeatureContext } from '#app/shell/types';

// Paths the user picks for a site (local sites design §4.4 "Path grants", §6.2): the native dialog in the desktop app,
// a typed path in a browser (mock mode has no files to show). A folder is granted for purpose `project`, which is how
// sites.detect and sites.create accept it; a picked PHP binary is approved by the core's "Run a program?" box.

export async function pickSiteFolder(ctx: FeatureContext): Promise<string | null> {
  const title = ctx.i18n.t('sites.add.chooseFolderTitle');
  if (ctx.platform.isElectron) return ctx.platform.openDirectory({ title, grant: 'project' });
  const typed = await ctx.dialogs.prompt({ title, label: ctx.i18n.t('sites.add.folderPath') });
  return typed?.trim() || null;
}

export async function pickPhpBinary(ctx: FeatureContext): Promise<string | null> {
  const title = ctx.i18n.t('sites.siteSettings.choosePhpTitle');
  if (ctx.platform.isElectron) return (await ctx.platform.openFile({ title }))?.[0] ?? null;
  const typed = await ctx.dialogs.prompt({ title, label: ctx.i18n.t('sites.siteSettings.phpPath') });
  return typed?.trim() || null;
}
