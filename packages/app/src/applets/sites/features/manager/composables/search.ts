import { Globe } from '@lucide/vue';

import type { FeatureContext } from '#app/shell/types';
import { useManagerUiStore } from '../stores/ui';

// The sites for Search (UI design pass principle 9, UI-19; board ShellPalette): each by name, with its Project (a
// branch site carries its main site's), so the palette lists this Project's under Go to and the rest under In other
// projects. Choosing one shows the sites applet at it.
export function registerSearch(ctx: FeatureContext): () => void {
  return ctx.search.source({
    id: 'sites.sites',
    applet: 'sites',
    icon: Globe,
    async items() {
      const sites = await ctx.core.sites.list({});
      return sites.map((site) => ({
        id: site.id,
        title: site.name,
        projectIds: site.projectId === null ? [] : [site.projectId],
        open: async () => {
          await ctx.commands.execute('app.switchApplet', { appletId: 'sites' });
          useManagerUiStore().select(site.id);
        },
      }));
    },
  });
}
