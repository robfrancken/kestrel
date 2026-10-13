import { toSuiteError } from '@suite/contracts';

import type { FeatureContext } from '../../../shell/types';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';

// What the pickers, the overview and the commands do. Every core call that can fail shows why in a toast and
// resolves; nothing here throws at the caller.

/** Runs `action`; on failure shows `title` and the error's message. Resolves to the result, or undefined. */
export async function attempt<T>(
  ctx: FeatureContext,
  title: string,
  action: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await action();
  } catch (error) {
    const e = toSuiteError(error);
    if (e.code !== 'PROMPT_CANCELLED' && e.code !== 'CANCELLED')
      ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(title), description: e.message });
    return undefined;
  }
}

/** A folder: the native dialog in the desktop app, a typed path in a browser (mock mode has no folders to show). */
export async function pickFolder(ctx: FeatureContext, title: string): Promise<string | null> {
  if (ctx.platform.isElectron) return ctx.platform.openDirectory({ title });
  const typed = await ctx.dialogs.prompt({ title, label: ctx.i18n.t('projects.openFolder.pathLabel') });
  return typed?.trim() || null;
}

/** "Open folder as Project…": picks the folder, then its dialog asks for the name and environments. */
export async function openFolderAsProject(ctx: FeatureContext): Promise<void> {
  const rootPath = await pickFolder(ctx, ctx.i18n.t('projects.openFolder.title'));
  if (rootPath) useProjectsUiStore().openFolder = rootPath;
}

/** "Locate…": points a Project whose folder is missing at where it is now. */
export async function locateFolder(ctx: FeatureContext, projectId: string): Promise<void> {
  const rootPath = await pickFolder(ctx, ctx.i18n.t('projects.overview.locateTitle'));
  if (!rootPath) return;
  await attempt(ctx, 'projects.error.locate', async () => {
    await ctx.core.projects.update({ projectId, patch: { rootPath } });
    await useProjectsStore().refresh(ctx.core);
  });
}

/** Opens the overview on the active Project, else the first one, else starts "Open folder as Project…". */
export async function manageProjects(ctx: FeatureContext): Promise<void> {
  const store = useProjectsStore();
  await attempt(ctx, 'projects.error.load', () => store.refresh(ctx.core));
  const projectId = store.active?.project.id ?? store.projects[0]?.id;
  if (projectId) useProjectsUiStore().showOverview(projectId);
  else await openFolderAsProject(ctx);
}
