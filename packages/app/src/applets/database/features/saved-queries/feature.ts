import { BookMarked } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { attach, openSaveDialog, type SaveDialogArgs } from './composables/host';

// Saved queries (WP 2.3 item 8): a right panel with a folder tree, and the "Save query" dialog the query feature
// opens with savedQueries.saveDialog. Opening a query goes to the query feature by command id (query.openSaved).

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'saved-queries',
  panels: [
    {
      id: 'savedQueries',
      location: 'right',
      title: 'saved-queries.panel.title',
      icon: BookMarked,
      order: 30,
      component: () => import('./components/SavedQueriesPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'savedQueries.show',
      title: 'saved-queries.command.show',
      category: 'saved-queries.category',
      icon: BookMarked,
      // Its panel is in a connection's workspace: off until one is open (hunt 5, F8).
      when: (c) => c['connection.id'] !== null,
      run: () => feature?.panels.open('savedQueries'),
    },
    {
      id: 'savedQueries.saveDialog',
      title: 'saved-queries.command.saveDialog',
      category: 'saved-queries.category',
      palette: false,
      run: (args) => openSaveDialog(args as SaveDialogArgs),
    },
  ],
  menus: [{ menu: 'app.view', command: 'savedQueries.show', group: '3-panels' }],
  setup(ctx) {
    feature = ctx;
    const detach = attach(ctx);
    return () => {
      detach();
      feature = null;
    };
  },
});
