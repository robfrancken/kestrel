import { ListTree } from '@lucide/vue';

import { defineFeature } from '../../../../shell/types';
import { useExplorerStore } from './stores/explorer';

// The schema sidebar (WP 2.1, spec NAV-1, NAV-5): the object tree, the database switcher and the schema filter.
// Other features' object actions arrive through `objectContext` menu contributions and command ids, never imports.

export default defineFeature({
  id: 'explorer',
  panels: [
    {
      id: 'explorer.tree',
      location: 'sidebar',
      title: 'explorer.panel.title',
      icon: ListTree,
      // First in the sidebar (spec WP 2.1 item 1).
      order: -100,
      component: () => import('./components/ExplorerPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'explorer.switchDatabase',
      title: 'explorer.command.switchDatabase',
      category: 'explorer.category',
      keybinding: { key: 'Mod+K' },
      when: (ctx) => ctx['connection.capabilities']?.multipleDatabases === true,
      run: () => useExplorerStore().openSwitcher(),
    },
  ],
  setup(ctx) {
    return useExplorerStore().bind(ctx);
  },
});
