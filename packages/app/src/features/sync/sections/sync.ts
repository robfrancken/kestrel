import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Sync (WP 5.20 plan §3.9), at the order the plan gives it.
export const syncSection: SettingsSectionDefinition = {
  id: 'sync',
  title: 'sync.settings.title',
  order: 72,
  group: 'projects',
  component: () => import('../components/SyncSection.vue'),
};
