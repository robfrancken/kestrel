import { defineFeature } from '#app/shell/types';
import { managerCommands } from './composables/commands';
import { attachManager } from './composables/context';
import { useBranchStore } from './stores/branch';
import { useSiteLogsStore } from './stores/logs';
import { useRecipeStore } from './stores/recipe';
import { useSitesStore } from './stores/sites';
import { useManagerUiStore } from './stores/ui';

// The sites applet's manager (local sites design §11): the sites sidebar, the shown site's header, Overview, Logs and
// Settings tabs, Add site, and the Run branch dialog with its branch sites (Phase 2, WP 13.12a); the Recipe tab and
// personal processes (WP 13.12b). The shell shows a later applet only through its welcome view, so the manager is that
// view. See README.md.

export default defineFeature({
  id: 'manager',
  welcomeView: () => import('./components/SitesManager.vue'),
  commands: managerCommands(),
  // Local sites design §4.2 "Settings" and §11.3: where preferred ports start, and what quitting and crashes do.
  settingsSections: [
    {
      id: 'sites',
      title: 'sites.settings.title',
      order: 75,
      keys: ['sites.basePort', 'sites.stopOnQuit', 'sites.autoRestart'],
    },
  ],
  setup(ctx) {
    const stops = [
      attachManager(ctx),
      useSitesStore().listen(ctx),
      useManagerUiStore().listen(),
      useSiteLogsStore().listen(ctx),
      useBranchStore().listen(ctx),
      useRecipeStore().listen(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
