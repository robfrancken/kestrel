import type { SettingsSectionDefinition } from '#app/shell/types';

// Editor (WP 2.7 item 3), with how its statements run (#74). UI-13 (board SetEditor): every setting shows, under
// headings for the text, typing and running SQL. Settings v2 (board SetEditor): a sample of the editor sits above them.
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
  headings: {
    'editor.fontFamily': 'settings.heading.text',
    'editor.lineNumbers': 'settings.heading.typing',
    'query.stopOnError': 'settings.heading.runSql',
  },
  preview: () => import('../components/EditorPreview.vue'),
};
