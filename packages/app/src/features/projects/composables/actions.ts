import { toSuiteError, type Project, type ProjectEnvironment, type SafetyLadder } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';
import { looserEnvironments } from './environments';
import { useProjectsStore } from '../stores/projects';
import { NO_PROJECT, useProjectsUiStore } from '../stores/ui';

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
      ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(title), description: errorText(e, ctx.i18n) });
    return undefined;
  }
}

/** A folder: the native dialog in the desktop app, a typed path in a browser (mock mode has no folders to show). */
export async function pickFolder(ctx: FeatureContext, title: string): Promise<string | null> {
  if (ctx.platform.isElectron) return ctx.platform.openDirectory({ title, grant: 'project' });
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

/**
 * Opens the overview on the active Project, else the first one, else on its empty state, which offers "Open folder as
 * Project…" (UI clarity audit 2, item 18: Manage never opens a folder picker by surprise).
 */
export async function manageProjects(ctx: FeatureContext): Promise<void> {
  const store = useProjectsStore();
  await attempt(ctx, 'projects.error.load', () => store.refresh(ctx.core));
  useProjectsUiStore().showOverview(store.active?.project.id ?? store.projects[0]?.id ?? NO_PROJECT);
}

/**
 * Saves a Project's environments; re-tagging one to a looser level, or removing one that has links, asks first, naming
 * them. Resolves whether it saved.
 */
export async function saveEnvironments(
  ctx: FeatureContext,
  project: Project,
  next: ProjectEnvironment[],
  ladder: SafetyLadder,
): Promise<boolean> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const looser = looserEnvironments(ladder, project.environments, next);
  if (
    looser.length > 0 &&
    !(await ctx.dialogs.confirm({
      title: t('projects.looser.title'),
      message: t('projects.looser.environments', { names: looser.map((e) => e.name).join(', ') }),
      confirmLabel: t('projects.looser.confirm'),
    }))
  )
    return false;
  const removed = project.environments.filter((e) => !next.some((n) => n.key === e.key));
  if (removed.length > 0) {
    const linked = (
      await Promise.all(
        removed.map(async (environment) => {
          const resolved = await attempt(ctx, 'projects.error.load', () =>
            ctx.core.projects.resolve({ projectId: project.id, environmentKey: environment.key }),
          );
          return (resolved?.links ?? []).map((link) => `${environment.name}: ${link.name}`);
        }),
      )
    ).flat();
    const confirmed = await ctx.dialogs.confirm({
      title: t('projects.environments.removeTitle', { names: removed.map((e) => e.name).join(', ') }),
      message:
        linked.length > 0
          ? t('projects.environments.removeLinks', { links: linked.join(', ') })
          : t('projects.environments.removeNoLinks'),
      confirmLabel: t('projects.environments.removeConfirm'),
      destructive: true,
    });
    if (!confirmed) return false;
  }
  const saved = await attempt(ctx, 'projects.error.update', async () => {
    await ctx.core.projects.update({ projectId: project.id, patch: { environments: next } });
    await useProjectsStore().refresh(ctx.core);
    return true;
  });
  return saved === true;
}

/** Removes a Project after asking; its folder and project file stay. The overview moves to another Project. */
export async function removeProject(ctx: FeatureContext, project: Project): Promise<void> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const confirmed = await ctx.dialogs.confirm({
    title: t('projects.overview.removeTitle', { name: project.name }),
    message: t('projects.overview.removeMessage'),
    confirmLabel: t('projects.overview.removeConfirm'),
    destructive: true,
  });
  if (!confirmed) return;
  const store = useProjectsStore();
  // Leaving it first means this window doesn't also say the active Project is gone.
  if (store.active?.project.id === project.id) store.select(null);
  await attempt(ctx, 'projects.error.remove', async () => {
    await ctx.core.projects.remove({ projectId: project.id });
    await store.refresh(ctx.core);
    useProjectsUiStore().overview = store.projects[0]?.id ?? null;
  });
}
