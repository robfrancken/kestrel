import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Accounts (review design §4.1): last of "You", after Keyboard shortcuts (60).
export const accountsSection: SettingsSectionDefinition = {
  id: 'accounts',
  title: 'accounts.settings.title',
  order: 62,
  group: 'you',
  component: () => import('../components/AccountsSection.vue'),
  actions: () => import('../components/AccountsActions.vue'),
};
