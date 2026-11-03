import { gate } from '#app/shell/gate';
import type { CommandDefinition } from '#app/shell/types';
import type { QueryTab } from '../composables/tab-controller';
import { QUERY_TAB_TYPE } from '../stores/query-tabs';
import { findResultEditing, hasPendingEdits, pendingResults } from './use-result-editing';

// Mod+S on a query tab (WP 3.1 acceptance criterion 3): with staged result edits it opens their review, otherwise
// query.save runs. This command is registered before query.save, and the keyboard runs the first enabled one.

export function commitEditsCommand(
  resolve: (args: { tabId?: string } | undefined) => QueryTab | null,
): CommandDefinition<{ tabId?: string } | undefined> {
  return {
    id: 'query.commitEdits',
    title: 'query.command.commitEdits',
    category: 'query.category',
    keybinding: { key: 'Mod+S' },
    ...gate(
      [(c) => c['tab.type'] === QUERY_TAB_TYPE, 'query.whyNot.noQueryTab'],
      [(c) => hasPendingEdits(c['tab.id']), 'query.whyNot.noEdits'],
    ),
    run: async (args) => {
      const tab = resolve(args);
      if (!tab) return;
      const pending = pendingResults(tab.id);
      const result = pending.find((r) => r.resultId === tab.flow.active.value) ?? pending[0];
      if (!result) return;
      tab.flow.select(result.resultId);
      await result.review.start();
    },
  };
}

// Database 1.x §4.1 (DATA-15): ⇧⌘V with an editable result's grid focused reads the clipboard into the
// paste-as-new-rows preview. tableBrowser.pasteAsNewRows has the same chord in table tabs; their contexts never
// overlap. Mod+V still pastes over cells.
export function pasteAsNewRowsCommand(
  resolve: (args: { tabId?: string } | undefined) => QueryTab | null,
): CommandDefinition<{ tabId?: string; resultId?: string } | undefined> {
  return {
    id: 'query.pasteAsNewRows',
    title: 'query.command.pasteAsNewRows',
    category: 'query.category',
    keybinding: { key: 'Mod+Shift+V' },
    when: (c) => c['tab.type'] === QUERY_TAB_TYPE && c.focus === 'grid' && c['grid.editable'],
    run: async (args) => {
      const resultId = args?.resultId ?? resolve(args)?.flow.active.value;
      if (resultId) await findResultEditing(resultId)?.pasteAsNewRows();
    },
  };
}
