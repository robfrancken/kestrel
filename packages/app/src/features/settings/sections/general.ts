import type { SettingsSectionDefinition } from '../../../shell/types';

// General (WP 2.7 item 3). The update settings are stored here; WP 3.4 acts on them. Its component adds the theme
// cards for appearance.lightTheme and appearance.darkTheme (theming design §10).
export const generalSection: SettingsSectionDefinition = {
  id: 'general',
  title: 'settings.section.general',
  order: 10,
  keys: [
    'appearance.theme',
    'appearance.density',
    'appearance.shape',
    'appearance.uiFontSize',
    'appearance.reducedMotion',
    'startup.restoreTabs',
    'query.confirmCloseWithTransaction',
    'updates.autoCheck',
    'updates.channel',
  ],
  component: () => import('../components/ThemesSection.vue'),
};
