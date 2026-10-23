import { watch } from 'vue';

import { defineFeature } from '#app/shell/types';
import { deploysCommands } from './composables/commands';
import { attachDeploys } from './composables/context';
import { useRecentDeploysStore } from './stores/recent';
import { useRunStore } from './stores/run';
import { useTargetsStore } from './stores/targets';
import { useDeployUiStore } from './stores/ui';

// The deploy applet's one feature (deploy applet design §4): the environments sidebar, a target's Activity, Releases,
// Recipe, Checks and Environment, the run with its plan and log, the Deploy sheet, and Home's Recent deploys. The shell
// shows a later applet only through its welcome view, so the workbench is that view. See README.md.

export default defineFeature({
  id: 'deploys',
  welcomeView: () => import('./components/DeployWorkbench.vue'),
  commands: deploysCommands(),
  // §3.9: how many runs this machine keeps per Project.
  settingsSections: [
    { id: 'deploy', title: 'deploy.settings.title', order: 85, keys: ['deploy.historyLimit'] },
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
      // Home's Recent deploys (deploy Phase 2 plan §3.9): after sites' section; hidden while this machine has no run.
      ctx.home.section({
        id: 'deploys',
        order: 40,
        title: 'deploy.home.title',
        component: () => import('./components/HomeDeploys.vue'),
        when: () => recent.runs.length > 0,
        count: () => recent.runs.length,
        link: {
          label: 'deploy.home.all',
          icon: 'arrow',
          run: () => ctx.commands.execute('app.switchApplet', { appletId: 'deploy' }),
        },
      }),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
