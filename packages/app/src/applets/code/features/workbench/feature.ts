import { defineFeature } from '#app/shell/types';

// The code applet's workbench (run-code design §6): scratchpads, the PHP editor, runs and their output. The shell shows
// a later applet only through its welcome view, so the workbench is that view and keeps its own tabs. See README.md.

export default defineFeature({
  id: 'workbench',
  welcomeView: () => import('./components/CodeWorkbench.vue'),
});
