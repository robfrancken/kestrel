import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Accounts (review design §4.1), after Servers (55).
export const accountsSection: SettingsSectionDefinition = {
  id: 'accounts',
  title: 'accounts.settings.title',
  order: 57,
  component: () => import('../components/AccountsSection.vue'),
};
