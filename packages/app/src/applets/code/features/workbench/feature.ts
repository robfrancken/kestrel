import { defineFeature } from '#app/shell/types';
import { attachWorkbench } from './composables/context';
import { useRunsStore } from './stores/runs';
import { useScratchpadsStore } from './stores/scratchpads';
import { useTargetsStore } from './stores/targets';

// The code applet's workbench (run-code design §6): scratchpads, the PHP editor, runs and their output. The shell shows
// a later applet only through its welcome view, so the workbench is that view and keeps its own tabs. See README.md.

export default defineFeature({
  id: 'workbench',
  welcomeView: () => import('./components/CodeWorkbench.vue'),
  setup(ctx) {
    const stops = [
      attachWorkbench(ctx),
      useRunsStore().listen(ctx),
      useTargetsStore().listen(ctx),
      useScratchpadsStore().listen(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
