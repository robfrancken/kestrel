import type { FeatureContext } from '#app/shell/types';
import { useProjectsFlag } from '../composables/flag';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';

// Home's Project (UI design pass §3, board Home): the window's Project, its environments in one sentence, its settings
// (the overview), and "Lately". Behind labs.projects like the rest of the Projects UI: with it off, or no Project, Home
// is the welcome. Returns the function that removes it.
export function registerHome(ctx: FeatureContext): () => void {
  const flag = useProjectsFlag();
  const projects = useProjectsStore();
  const list = new Intl.ListFormat(undefined, { type: 'conjunction' });
  return ctx.home.project({
    current: () => {
      const active = flag.value ? projects.active : null;
      if (!active) return null;
      const { environments } = active.project;
      const summary =
        environments.length === 1
          ? ctx.i18n.t('projects.home.summaryOne', { current: active.environment.name })
          : ctx.i18n.t('projects.home.summary', {
              count: environments.length,
              list: list.format(environments.map((environment) => environment.name)),
              current: active.environment.name,
            });
      return { name: active.project.name, summary };
    },
    openSettings: () => {
      const active = projects.active;
      if (active) useProjectsUiStore().showOverview(active.project.id);
    },
    activity: () => import('../components/home/HomeLately.vue'),
  });
}
