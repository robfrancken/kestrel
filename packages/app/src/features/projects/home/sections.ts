import type { FeatureContext } from '#app/shell/types';
import { useProjectsFlag } from '../composables/flag';
import { showProject } from '../composables/page';
import { useActivityStore } from '../stores/activity';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';

// Home's Projects, Recent activity and Servers sections (home design §3 items 1, 3, 4, approved canvas), behind
// labs.projects like the rest of the Projects UI. Recent activity sits beside Databases (order 25, aside), so the page
// reads in the order it shows. Returns the function that removes them.
export function registerHomeSections(ctx: FeatureContext): () => void {
  const flag = useProjectsFlag();
  const projects = useProjectsStore();
  const servers = useServersStore();
  const activity = useActivityStore();
  const ui = useProjectsUiStore();
  /** The Project the Timeline link opens: the window's, else the one the newest event is about. */
  const timelineProject = (): { id: string; name: string } | null => {
    const active = projects.active?.project;
    if (active) return active;
    const projectId = activity.events[0]?.projectId;
    return projectId ? { id: projectId, name: projects.byId(projectId)?.name ?? '' } : null;
  };
  const addServer = (): void => {
    ui.serverForm = { serverId: null, linkTo: null };
  };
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
      count: () => projects.projects.length,
      link: {
        label: 'projects.home.projects.all',
        icon: 'arrow',
        run: () => ctx.commands.execute('projects.manage'),
        when: () => projects.projects.length > 0,
      },
    }),
    ctx.home.section({
      id: 'activity',
      order: 25,
      aside: true,
      title: 'projects.home.activity.title',
      component: () => import('../components/home/HomeActivity.vue'),
      when: () => flag.value && projects.projects.length > 0 && activity.events.length > 0,
      link: {
        label: () =>
          timelineProject()?.name ? 'projects.home.activity.timelineOf' : 'projects.home.activity.timeline',
        params: () => ({ name: timelineProject()?.name }),
        icon: 'arrow',
        run: () => {
          const project = timelineProject();
          if (project) showProject(ctx.pages, project.id, { timeline: {} });
        },
      },
    }),
    ctx.home.section({
      id: 'servers',
      order: 30,
      title: 'projects.home.servers.title',
      component: () => import('../components/home/HomeServers.vue'),
      when: () => flag.value,
      empty: () => servers.servers.length === 0,
      emptyText: 'projects.home.servers.empty',
      action: { label: 'projects.home.servers.add', run: addServer },
      count: () => servers.servers.length,
      link: {
        label: 'projects.home.servers.add',
        icon: 'add',
        run: addServer,
        when: () => servers.servers.length > 0,
      },
    }),
  ];
  return () => {
    for (const remove of removes) remove();
  };
}
