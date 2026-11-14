import { defineFeature } from '#app/shell/types';
import { overviewCommands } from './composables/commands';
import { attachOverview } from './composables/context';
import { registerHomeTool } from './composables/home';
import { useMonitorServersStore } from './stores/servers';

// The monitor applet's overview (monitor applet design §5.2): the watched servers by environment, what needs you, the
// Watch a server dialog, the commands and hand-offs, and Home's row. The shell shows a later applet only through its
// welcome view, so the view is this feature's; it draws a server's page through the registry (the servers feature's
// tab type `monitor.server`), so neither feature imports the other.

export default defineFeature({
  id: 'monitor-overview',
  welcomeView: () => import('./components/MonitorView.vue'),
  commands: overviewCommands(),
  setup(ctx) {
    const store = useMonitorServersStore();
    const stops = [attachOverview(ctx), store.listen(ctx), registerHomeTool(ctx)];
    void store.load();
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
