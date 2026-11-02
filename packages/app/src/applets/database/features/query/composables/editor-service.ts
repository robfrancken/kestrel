import type { TabState } from '@suite/contracts';
import { statementAt } from '@suite/sql-tools';

import type { QueryEditorHandle, QueryEditorService } from '#app/shell/types';
import type { QueryTab } from './tab-controller';

// The `queryEditor` service (WP 5.17 plan §3.7.1): a query tab on screen, for a feature that helps write its SQL (the AI
// assistant), without either feature importing the other. It reads the tab and shows suggestions; it runs nothing.

/** The handle of a tab whose editor is mounted; null while it is off screen. */
export function queryEditorHandle(tab: QueryTab): QueryEditorHandle | null {
  const editor = tab.editor.value;
  if (!editor) return null;
  return {
    tabId: tab.id,
    connectionId: tab.connectionId === '' ? null : tab.connectionId,
    database: tab.session.value?.database ?? null,
    schema: tab.session.value?.schema ?? null,
    dialect: tab.dialect(),
    selection() {
      const range = tab.selection.value;
      if (range && range.to > range.from)
        return { from: range.from, to: range.to, text: tab.text.value.slice(range.from, range.to) };
      return { from: tab.cursor.value, to: tab.cursor.value, text: '' };
    },
    statementAt(offset) {
      const found = statementAt(tab.text.value, offset ?? tab.cursor.value, tab.dialect());
      return found ? { from: found.start, to: found.end, sql: found.text } : null;
    },
    failed(index) {
      const messages = tab.run.value?.messages ?? [];
      const message =
        index === undefined
          ? messages.find((m) => m.error !== null)
          : messages.find((m) => m.index === index);
      if (!message?.error) return null;
      // The text there has changed since it failed: a fix would replace something else.
      if (tab.text.value.slice(message.from, message.to) !== message.sql) return null;
      return { from: message.from, to: message.to, sql: message.sql, error: message.error };
    },
    plan() {
      const state = tab.plan.value;
      return state?.status === 'done' && state.plan ? { sql: state.sql, plan: state.plan } : null;
    },
    editor: {
      showSuggestion: (suggestion) => editor.showSuggestion(suggestion),
      suggestionShowing: () => editor.suggestionShowing(),
      cursorCoords: () => editor.cursorCoords(),
      focus: () => editor.focus(),
    },
  };
}

export function createQueryEditorService(deps: {
  peek(tabId: string): QueryTab | null;
  active(): TabState | null;
}): QueryEditorService {
  const byTab = (tabId: string): QueryEditorHandle | null => {
    const tab = deps.peek(tabId);
    return tab ? queryEditorHandle(tab) : null;
  };
  return {
    byTab,
    active: () => {
      const tab = deps.active();
      return tab ? byTab(tab.id) : null;
    },
  };
}

/** What the service answers once the query feature is gone. */
export const NO_QUERY_EDITORS: QueryEditorService = { byTab: () => null, active: () => null };
