import type { SettingsSectionDefinition } from '../../../shell/types';

// Protected environments (suite integration §4.3): the environment tags in which an applet asks before a risky action.
export const protectionSection: SettingsSectionDefinition = {
  id: 'protection',
  title: 'settings.section.protection',
  order: 45,
  keys: ['protection.confirmTags'],
};
