import type { SettingsSectionDefinition } from '../../../shell/types';

// Keyboard shortcuts (WP 2.7 item 4): the keymap editor writes `keymap.overrides`.
export const keymapSection: SettingsSectionDefinition = {
  id: 'keymap',
  title: 'settings.section.keymap',
  order: 60,
  keys: ['keymap.overrides'],
  component: () => import('../components/KeymapEditor.vue'),
};
