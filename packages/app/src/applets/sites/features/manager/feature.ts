import { defineFeature } from '#app/shell/types';
import { managerCommands } from './composables/commands';
import { attachManager } from './composables/context';
import { useSiteLogsStore } from './stores/logs';
import { useSitesStore } from './stores/sites';
import { useManagerUiStore } from './stores/ui';

// The sites applet's manager (local sites design §11): the sites sidebar, the shown site's header, Overview, Logs and
// Settings tabs, and Add site. The shell shows a later applet only through its welcome view, so the manager is that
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
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
