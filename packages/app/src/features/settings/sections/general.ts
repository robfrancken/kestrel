import type { SettingsSectionDefinition } from '#app/shell/types';

// General (WP 2.7 item 3). The update settings are stored here; WP 3.4 acts on them. The editor command, OS
// notifications and the Project timeline's retention are suite principles F4's (§5.3, §6, §7). The appearance.*
// settings and the theme cards live in the Appearance section.
export const generalSection: SettingsSectionDefinition = {
  id: 'general',
  title: 'settings.section.general',
  order: 10,
  keys: [
    'startup.restoreTabs',
    'query.confirmCloseWithTransaction',
    'updates.autoCheck',
    'updates.channel',
    'shell.editorCommand',
    'notifications.os',
    'timeline.retention',
  ],
};
