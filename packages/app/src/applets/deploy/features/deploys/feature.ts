import { History, Rocket } from '@lucide/vue';
import { watch } from 'vue';

import { defineFeature } from '#app/shell/types';
import { deploysCommands } from './composables/commands';
import { attachDeploys } from './composables/context';
import { registerHomeTool } from './composables/home';
import { registerSearch } from './composables/search';
import { useRecentDeploysStore } from './stores/recent';
import { useRunStore } from './stores/run';
import { useTargetsStore } from './stores/targets';
import { useDeployUiStore } from './stores/ui';

// The deploy applet's one feature (deploy applet design §4): the environments sidebar, a target's Activity, Releases,
// Recipe, Checks and Environment, the run with its plan and log, the Deploy sheet, and Home's row. The shell
// shows a later applet only through its welcome view, so the workbench is that view. See README.md.

export default defineFeature({
  id: 'deploys',
  welcomeView: () => import('./components/DeployWorkbench.vue'),
  commands: deploysCommands(),
  // §3.9: how many runs this machine keeps per Project.
  settingsSections: [
    // Settings v2 (board SetOrbit): one Deploys card, its row with its tile and unit.
    {
      id: 'deploy',
      title: 'deploy.settings.title',
      order: 85,
      keys: ['deploy.historyLimit'],
      headings: { 'deploy.historyLimit': 'deploy.settings.heading.deploys' },
      icons: {
        rows: { 'deploy.historyLimit': History },
        groups: { 'deploy.settings.heading.deploys': Rocket },
      },
    },
  ],
  setup(ctx) {
    const ui = useDeployUiStore();
    const run = useRunStore();
    const recent = useRecentDeploysStore();
    const stops = [
      attachDeploys(ctx),
      useTargetsStore().listen(ctx),
      ui.listen(),
      run.listen(ctx),
      // The run on screen is the one this window watches.
      watch(
        () => ui.runId,
        (id) => void (id === null ? run.hide() : run.show(id)),
        { immediate: true },
      ),
      recent.listen(ctx),
      // Home's row for the deploy applet (UI design pass §3).
      registerHomeTool(ctx),
      // Search's Servers (UI-19).
      registerSearch(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
