import { effectScope } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { useProjectSections } from './projects';

// The database applet's row and stat tile on Home (UI design pass §3, board Home v2): how many saved databases the
// window's Project links, from core data (useProjectSections), never the projects feature. Returns the function that
// removes it.
export function registerHomeTool(ctx: FeatureContext): () => void {
  const scope = effectScope(true);
  const projects = scope.run(() => useProjectSections(ctx.core));
  const workspace = useWorkspaceStore();
  const store = useConnectionsStore();
  /** How many saved databases the window's Project links; null without a Project. */
  const linked = (): number | null => {
    const active = workspace.activeProject;
    const project = active ? projects?.value.find((p) => p.id === active.projectId) : undefined;
    return project ? project.connectionIds.filter((id) => store.byId(id) !== null).length : null;
  };
  const remove = ctx.home.tool({
    applet: 'database',
    state: () => {
      const count = linked();
      return count === null ? null : { text: ctx.i18n.t('connections.home.state', { count }, count) };
    },
    stat: () => {
      const count = linked();
      return count === null
        ? null
        : { value: count, label: ctx.i18n.t('connections.home.stat', { count }, count) };
    },
  });
  return () => {
    remove();
    scope.stop();
  };
}
