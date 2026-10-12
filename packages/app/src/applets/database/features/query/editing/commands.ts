import type { CommandDefinition } from '../../../../../shell/types';
import type { QueryTab } from '../composables/tab-controller';
import { QUERY_TAB_TYPE } from '../stores/query-tabs';
import { hasPendingEdits, pendingResults } from './use-result-editing';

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
    when: (c) => c['tab.type'] === QUERY_TAB_TYPE && hasPendingEdits(c['tab.id']),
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
