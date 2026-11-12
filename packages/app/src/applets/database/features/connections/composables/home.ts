import { effectScope } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { useProjectSections } from './projects';

// The database applet's row on Home (UI design pass §3, board Home): how many saved databases the window's Project
// links, from core data (useProjectSections), never the projects feature. Returns the function that removes it.
export function registerHomeTool(ctx: FeatureContext): () => void {
  const scope = effectScope(true);
  const projects = scope.run(() => useProjectSections(ctx.core));
  const workspace = useWorkspaceStore();
  const store = useConnectionsStore();
  const remove = ctx.home.tool({
    applet: 'database',
    state: () => {
      const active = workspace.activeProject;
      const project = active ? projects?.value.find((p) => p.id === active.projectId) : undefined;
      if (!project) return null;
      const count = project.connectionIds.filter((id) => store.byId(id) !== null).length;
      return { text: ctx.i18n.t('connections.home.state', { count }, count) };
    },
  });
  return () => {
    remove();
    scope.stop();
  };
}
