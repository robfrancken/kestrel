import type { SettingsSectionDefinition } from '#app/shell/types';

// Protected environments (suite principles §4.2): the safety ladder, one rung per environment tag and risk class, and
// the active Project's team floors. protection.confirmTags is retired (migrated into safety.ladder by the core).
export const protectionSection: SettingsSectionDefinition = {
  id: 'protection',
  title: 'settings.section.protection',
  order: 45,
  group: 'safety',
  keys: ['safety.ladder'],
  component: () => import('../components/protection/ProtectionSection.vue'),
};
