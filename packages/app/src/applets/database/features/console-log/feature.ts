import { ScrollText } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { useConsoleLogStore } from './stores/console';

// The console log (WP 2.3 item 9): a bottom panel listing every statement the core sends for the active connection,
// from console.entry events, which this feature collects from startup.

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'console-log',
  panels: [
    {
      id: 'console',
      location: 'bottom',
      title: 'console-log.panel.title',
      icon: ScrollText,
      order: 10,
      component: () => import('./components/ConsolePanel.vue'),
    },
  ],
  commands: [
    {
      id: 'consoleLog.toggle',
      title: 'console-log.command.toggle',
      category: 'console-log.category',
      icon: ScrollText,
      keybinding: { key: 'Mod+Shift+L' },
      // Its panel is in a connection's workspace: off until one is open (hunt 5, F8).
      when: (c) => c['connection.id'] !== null,
      run: () => feature?.panels.toggle('console'),
    },
  ],
  menus: [{ menu: 'app.view', command: 'consoleLog.toggle', group: '3-panels' }],
  setup(ctx) {
    feature = ctx;
    const store = useConsoleLogStore();
    const off = ctx.core.on('console.entry', (entry) => store.add(entry));
    return () => {
      off();
      feature = null;
    };
  },
});
