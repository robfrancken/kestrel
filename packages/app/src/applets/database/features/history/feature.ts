import { History } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';

// Searchable query history (WP 2.3 item 7): a right panel over history.search. Opening and inserting an entry go to
// the query feature by command id (query.openHistoryEntry, query.insertText or query.newTab).

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'history',
  panels: [
    {
      id: 'history',
      location: 'right',
      title: 'history.panel.title',
      icon: History,
      order: 20,
      component: () => import('./components/HistoryPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'history.show',
      title: 'history.command.show',
      category: 'history.category',
      icon: History,
      keybinding: { key: 'Mod+Shift+H' },
      // Its panel is in a connection's workspace: off until one is open (hunt 5, F8).
      when: (c) => c['connection.id'] !== null,
      run: () => feature?.panels.open('history'),
    },
  ],
  menus: [{ menu: 'app.view', command: 'history.show', group: '3-panels' }],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
