import { Server } from '@lucide/vue';

import { loadProjectTargets, projectsOf } from '#app/shared/composables/project-targets';
import type { FeatureContext } from '#app/shell/types';

// The saved Servers for Search (UI design pass principle 9, UI-19; board ShellPalette): each by name, with the Projects
// it's linked to, so the palette lists this Project's under Go to and the rest under In other projects. Choosing one
// opens its Server page, as the sidebar does.
export function registerSearch(ctx: FeatureContext): () => void {
  return ctx.search.source({
    id: 'deploy.servers',
    applet: 'deploy',
    icon: Server,
    async items() {
      const [servers, projects] = await Promise.all([
        ctx.core.servers.list(),
        loadProjectTargets(ctx.core, 'shared', 'server').catch(() => []),
      ]);
      return servers.map((server) => ({
        id: server.id,
        title: server.name,
        projectIds: projectsOf(projects, server.id),
        open: () => ctx.commands.execute('deploy.openServer', { payload: { serverId: server.id } }),
      }));
    },
  });
}
