import { formatSql } from '@suite/sql-tools';

import type { QueryTab } from './tab-controller';

// query.format (WP 2.3 item 3): formatSql in the connection's dialect with the `editor.formatKeywordCase` setting.
// Through the editor it is one undoable change (formatWith); without a mounted editor the text is replaced.

export function formatTab(tab: QueryTab): void {
  const settings = tab.deps.settings;
  const options = {
    keywordCase: settings.get('editor.formatKeywordCase'),
    indent: ' '.repeat(settings.get('editor.tabSize')),
  };
  const dialect = tab.dialect();
  const format = (sql: string): string => formatSql(sql, dialect, options);
  const editor = tab.editor.value;
  if (editor) editor.formatWith(format);
  else tab.setText(format(tab.text.value));
}
