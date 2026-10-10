import type { SettingsSectionDefinition } from '../../../shell/types';

// Editor (WP 2.7 item 3).
export const editorSection: SettingsSectionDefinition = {
  id: 'editor',
  title: 'settings.section.editor',
  order: 20,
  keys: [
    'editor.fontFamily',
    'editor.fontSize',
    'editor.tabSize',
    'editor.lineNumbers',
    'editor.wordWrap',
    'editor.autocomplete',
    'editor.formatKeywordCase',
  ],
};
