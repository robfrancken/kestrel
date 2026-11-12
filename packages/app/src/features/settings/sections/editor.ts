import type { SettingsSectionDefinition } from '#app/shell/types';

// Editor (WP 2.7 item 3), with how its statements run (#74).
export const editorSection: SettingsSectionDefinition = {
  id: 'editor',
  title: 'settings.section.editor',
  order: 20,
  group: 'you',
  keys: [
    'editor.fontFamily',
    'editor.fontSize',
    'editor.tabSize',
    'editor.lineNumbers',
    'editor.wordWrap',
    'editor.autocomplete',
    'editor.keyBindings',
    'editor.formatKeywordCase',
    'query.stopOnError',
    'query.statementTimeoutSeconds',
  ],
  // UI design pass §2: the font size, suggestions and how statements run show; the rest folds.
  more: [
    'editor.fontFamily',
    'editor.tabSize',
    'editor.lineNumbers',
    'editor.wordWrap',
    'editor.keyBindings',
    'editor.formatKeywordCase',
  ],
};
