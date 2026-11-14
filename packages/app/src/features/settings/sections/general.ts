import type { SettingsSectionDefinition } from '#app/shell/types';

// General (WP 2.7 item 3). The update settings are stored here; WP 3.4 acts on them. The editor command, OS
// notifications and the Project timeline's retention are suite principles F4's (§5.3, §6, §7). The appearance.*
// settings and the theme cards live in the Appearance section. The interface language comes first (WP 5.22). UI-13
// (board SetGeneral): the settings sit under small headings, one per thing they're about.
export const generalSection: SettingsSectionDefinition = {
  id: 'general',
  title: 'settings.section.general',
  order: 10,
  group: 'you',
  keys: [
    'general.language',
    'startup.restoreTabs',
    'query.confirmCloseWithTransaction',
    'updates.autoCheck',
    'updates.channel',
    'shell.editorCommand',
    'notifications.os',
    'timeline.retention',
  ],
  more: ['query.confirmCloseWithTransaction', 'timeline.retention'],
  headings: {
    'general.language': 'settings.heading.language',
    'startup.restoreTabs': 'settings.heading.startup',
    'updates.autoCheck': 'settings.heading.updates',
    'shell.editorCommand': 'settings.heading.editorCommand',
    'notifications.os': 'settings.heading.notifications',
  },
};
