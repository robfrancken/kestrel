import type { FeatureContext } from '#app/shell/types';

// A Project is a workspace (UI design pass principle 9, UI-19): something that belongs to another Project, or to no
// Project, opens there. The window switches first, through the projects feature's command (a feature never imports
// another), and a toast says where it went.

const SWITCH = 'projects.switch';

/**
 * Makes `projectId` the window's Project (null: No project) before `what` is shown: its name, or a hand-off's title,
 * after a colon in the toast ("Switched to shop: Show the sign-off for a commit"), so either reads right. Without
 * the projects feature there are no Projects to switch, so nothing happens. A Project that isn't there (removed, or an
 * id nobody has) is no reason to leave this one: the window stays, says nothing, and what opens says what it can't find.
 */
export async function switchProjectFirst(
  ctx: Pick<FeatureContext, 'core' | 'commands' | 'toasts' | 'i18n'>,
  projectId: string | null,
  what: string,
): Promise<void> {
  if (!ctx.commands.exists(SWITCH)) return;
  const project = projectId === null ? null : await ctx.core.projects.get({ projectId }).catch(() => null);
  if (projectId !== null && project === null) return;
  await ctx.commands.execute(SWITCH, { projectId });
  ctx.toasts.show({
    kind: 'info',
    title: project
      ? ctx.i18n.t('shell.projectSwitch.to', { project: project.name, what })
      : ctx.i18n.t('shell.projectSwitch.none', { what }),
  });
}
