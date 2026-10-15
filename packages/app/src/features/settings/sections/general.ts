import type { SettingsSectionDefinition } from '#app/shell/types';

// General (WP 2.7 item 3). The update settings are stored here; WP 3.4 acts on them. Its component adds the theme
// cards for appearance.lightTheme and appearance.darkTheme (theming design §10), and draws appearance.shape as cards
// right after the theme row (design-language D5). The editor command, OS notifications and the Project timeline's
// retention are suite principles F4's (§5.3, §6, §7).
export const generalSection: SettingsSectionDefinition = {
  id: 'general',
  title: 'settings.section.general',
  order: 10,
  keys: [
    'appearance.theme',
    'appearance.shape',
    'appearance.density',
    'appearance.uiFontSize',
    'appearance.reducedMotion',
    'startup.restoreTabs',
    'query.confirmCloseWithTransaction',
    'updates.autoCheck',
    'updates.channel',
    'shell.editorCommand',
    'notifications.os',
    'timeline.retention',
  ],
  component: () => import('../components/ThemesSection.vue'),
};
