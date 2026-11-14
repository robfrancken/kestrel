import type { SettingsSectionDefinition } from '#app/shell/types';

// History (WP 2.7 item 3): the two limits, and "Clear all history".
export const historySection: SettingsSectionDefinition = {
  id: 'history',
  title: 'settings.section.history',
  order: 50,
  applet: 'database',
  keys: ['history.retentionDays', 'history.maxEntries'],
  component: () => import('../components/HistorySection.vue'),
};
