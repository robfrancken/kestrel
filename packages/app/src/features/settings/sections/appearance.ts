import type { SettingsSectionDefinition } from '#app/shell/types';

// Appearance (design-language D4, maintainer amendment 2026-10-15): every appearance.* setting, directly after
// General. Its component adds the theme cards for appearance.lightTheme and appearance.darkTheme (theming design
// §10), the custom-theme actions, and draws appearance.shape as cards right after the theme row (D5).
export const appearanceSection: SettingsSectionDefinition = {
  id: 'appearance',
  title: 'settings.section.appearance',
  order: 15,
  group: 'you',
  keys: [
    'appearance.theme',
    'appearance.shape',
    'appearance.density',
    'appearance.uiFontSize',
    'appearance.reducedMotion',
  ],
  component: () => import('../components/ThemesSection.vue'),
};
