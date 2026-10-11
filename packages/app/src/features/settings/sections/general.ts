import type { SettingsSectionDefinition } from '../../../shell/types';

// General (WP 2.7 item 3). The update settings are stored here; WP 3.4 acts on them.
export const generalSection: SettingsSectionDefinition = {
  id: 'general',
  title: 'settings.section.general',
  order: 10,
  keys: [
    'appearance.theme',
    'appearance.density',
    'appearance.uiFontSize',
    'startup.restoreTabs',
    'query.confirmCloseWithTransaction',
    'updates.autoCheck',
    'updates.channel',
  ],
};
