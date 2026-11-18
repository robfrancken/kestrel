import type { SettingsSectionDefinition } from '#app/shell/types';

// Privacy and diagnostics (WP 2.7 item 3, APP-7).
export const privacySection: SettingsSectionDefinition = {
  id: 'privacy',
  title: 'settings.section.privacy',
  order: 70,
  group: 'safety',
  keys: ['privacy.logLevel'],
  component: () => import('../components/PrivacySection.vue'),
};
