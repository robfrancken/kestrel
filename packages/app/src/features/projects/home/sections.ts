import type { FeatureContext } from '#app/shell/types';
import { useProjectsFlag } from '../composables/flag';
import { useActivityStore } from '../stores/activity';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';

// Home's Projects, Servers and Recent activity sections (home design §3 items 1, 3, 4), behind labs.projects like the
// rest of the Projects UI. Returns the function that removes them.
export function registerHomeSections(ctx: FeatureContext): () => void {
  const flag = useProjectsFlag();
  const projects = useProjectsStore();
  const servers = useServersStore();
  const activity = useActivityStore();
  const ui = useProjectsUiStore();
  const removes = [
    ctx.home.section({
      id: 'projects',
      order: 10,
      title: 'projects.home.projects.title',
      component: () => import('../components/home/HomeProjects.vue'),
      when: () => flag.value,
      empty: () => projects.projects.length === 0,
      emptyText: 'projects.home.projects.empty',
      action: { label: 'projects.home.projects.new', run: () => ctx.commands.execute('projects.open') },
    }),
    ctx.home.section({
      id: 'servers',
      order: 30,
      title: 'projects.home.servers.title',
      component: () => import('../components/home/HomeServers.vue'),
      when: () => flag.value,
      empty: () => servers.servers.length === 0,
      emptyText: 'projects.home.servers.empty',
      action: {
        label: 'projects.home.servers.add',
        run: () => {
          ui.serverForm = { serverId: null, linkTo: null };
        },
      },
    }),
    ctx.home.section({
      id: 'activity',
      order: 40,
      title: 'projects.home.activity.title',
      component: () => import('../components/home/HomeActivity.vue'),
      when: () => flag.value && projects.projects.length > 0 && activity.events.length > 0,
    }),
  ];
  return () => {
    for (const remove of removes) remove();
  };
}
