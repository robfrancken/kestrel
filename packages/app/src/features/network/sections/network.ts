import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Network (suite principles §3.4), after Privacy (70).
export const networkSection: SettingsSectionDefinition = {
  id: 'network',
  title: 'network.settings.title',
  order: 75,
  group: 'safety',
  component: () => import('../components/NetworkSection.vue'),
};
