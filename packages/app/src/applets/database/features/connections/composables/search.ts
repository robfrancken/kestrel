import { Database } from '@lucide/vue';

import { loadProjectTargets, projectsOf } from '#app/shared/composables/project-targets';
import type { FeatureContext } from '#app/shell/types';

// The saved connections for Search (UI design pass principle 9, UI-19; board ShellPalette): each by name, with the
// Projects it's linked to, so the palette lists this Project's under Go to and the rest under In other projects.
// Choosing one opens it, as the start page does.
export function registerSearch(ctx: FeatureContext): () => void {
  return ctx.search.source({
    id: 'database.connections',
    applet: 'database',
    icon: Database,
    async items() {
      const [{ connections }, projects] = await Promise.all([
        ctx.core.connections.list(),
        loadProjectTargets(ctx.core, 'database', 'connection').catch(() => []),
      ]);
      return connections.map((connection) => ({
        id: connection.id,
        title: connection.name,
        projectIds: projectsOf(projects, connection.id),
        open: () => ctx.commands.execute('connections.open', { connectionId: connection.id }),
      }));
    },
  });
}
