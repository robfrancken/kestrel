import { defineFeature } from '#app/shell/types';

// Community drivers (WP 5.2 plan §3.9): Settings → Drivers lists the installed drivers and the registry's, installs,
// updates, rolls back and uninstalls them, and edits where the registry's list comes from.
// Last on {applet.database}'s settings page (UI design pass §2: "Drivers and tools").
export default defineFeature({
  id: 'plugins',
  settingsSections: [
    {
      id: 'drivers',
      title: 'plugins.settings.title',
      order: 58,
      keys: ['plugins.registryUrl'],
      component: () => import('./components/DriversSection.vue'),
    },
  ],
});
