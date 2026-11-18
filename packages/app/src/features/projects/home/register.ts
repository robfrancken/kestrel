import type { FeatureContext } from '#app/shell/types';
import { useProjectsFlag } from '../composables/flag';
import { showProject } from '../composables/page';
import { useProjectsStore } from '../stores/projects';

// Home's Project (UI design pass §3, board Home v2): the window's Project, its folder and its environments (the one
// you're working in marked), its settings (the overview), and its Activity; with none picked, the Projects to pick
// from. Behind labs.projects like the rest of the Projects UI: with it off, or no Projects at all, Home is the welcome.
// Returns the function that removes it.
export function registerHome(ctx: FeatureContext): () => void {
  const flag = useProjectsFlag();
  const projects = useProjectsStore();
  return ctx.home.project({
    current: () => {
      const active = flag.value ? projects.active : null;
      if (!active) return null;
      const { project, environment: current } = active;
      return {
        name: project.name,
        folder: project.rootPath,
        environments: project.environments.map(({ key, name, tag }) => ({
          key,
          name,
          tag,
          current: key === current.key,
        })),
        fileError: project.fileState === 'invalid',
      };
    },
    openSettings: () => {
      const active = projects.active;
      if (active) showProject(ctx.pages, active.project.id);
    },
    // The sidebar picker's list and its pick, for Home while the window has no Project.
    choices: () =>
      flag.value
        ? projects.projects.map((project) => ({
            id: project.id,
            name: project.name,
            folder: project.rootPath,
            tags: project.environments.map((environment) => environment.tag),
            missing: project.missing,
            fileError: project.fileState === 'invalid',
          }))
        : [],
    pick: (projectId) => projects.select(projectId),
    activity: () => import('../components/home/HomeLately.vue'),
  });
}
