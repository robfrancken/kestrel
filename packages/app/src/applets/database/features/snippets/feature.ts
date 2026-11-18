import { Braces, Plus } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { requestPanel, trackFocus, type PanelRequest } from './composables/host';

// Snippets (WP 5.13, SNIP-1, SNIP-2): a right panel over the setting snippets.library, with new, edit, delete, import
// and export. Inserting goes to the query feature by command id (query.insertSnippet); the query tab reads the same
// setting for its completion.

let feature: FeatureContext | null = null;

function show(request: PanelRequest): void {
  requestPanel(request);
  feature?.panels.open('snippets');
}

export default defineFeature({
  id: 'snippets',
  panels: [
    {
      id: 'snippets',
      location: 'right',
      title: 'snippets.panel.title',
      icon: Braces,
      order: 35,
      component: () => import('./components/SnippetsPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'snippets.show',
      title: 'snippets.command.show',
      category: 'snippets.category',
      icon: Braces,
      // Its panel is in a connection's workspace: off until one is open (hunt 5, F8).
      when: (c) => c['connection.id'] !== null,
      run: () => show('search'),
    },
    {
      id: 'snippets.new',
      title: 'snippets.command.new',
      category: 'snippets.category',
      icon: Plus,
      run: () => show('new'),
    },
  ],
  menus: [{ menu: 'app.view', command: 'snippets.show', group: '3-panels' }],
  settingsSections: [
    {
      id: 'snippets',
      title: 'snippets.settings.title',
      order: 46,
      // Declared so settings search finds the section (APP-8); the component renders it.
      keys: ['snippets.library'],
      component: () => import('./components/SnippetsSettingsSection.vue'),
    },
  ],
  setup(ctx) {
    feature = ctx;
    const untrack = trackFocus();
    return () => {
      untrack();
      feature = null;
    };
  },
});
