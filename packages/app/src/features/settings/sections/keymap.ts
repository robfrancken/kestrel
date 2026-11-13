import type { SettingsSectionDefinition } from '#app/shell/types';

// Keyboard shortcuts (WP 2.7 item 4): the keymap editor writes `keymap.overrides`; Reset all is in the header's ···
// menu (UI-13).
export const keymapSection: SettingsSectionDefinition = {
  id: 'keymap',
  title: 'settings.section.keymap',
  order: 60,
  group: 'you',
  keys: ['keymap.overrides'],
  component: () => import('../components/KeymapEditor.vue'),
  actions: () => import('../components/KeymapActions.vue'),
};
