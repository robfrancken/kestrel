import type { Snippet, SnippetFileEntry } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';
import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { mergeImported, removeSnippet, upsertSnippet, type UpsertError } from '../composables/library';

// The snippets library (WP 5.13 plan §2.9): the setting snippets.library, read from the settings store and written
// whole on each change. settings.changed keeps every window current; across windows the last write wins.

export interface SnippetStore {
  library: ComputedRef<Snippet[]>;
  newId(): string;
  /** Adds or replaces a snippet; the rule it breaks, or null once written. */
  save(snippet: Snippet): Promise<UpsertError | null>;
  remove(id: string): Promise<void>;
  /** Adds a file's entries to one scope (null = every connection). */
  addImported(
    entries: readonly SnippetFileEntry[],
    connectionId: string | null,
  ): Promise<{ added: number; skipped: number }>;
}

export function useSnippets(): SnippetStore {
  const settings = useSettingsStore();
  const library = computed(() => settings.settings['snippets.library']);
  const write = (next: Snippet[]): Promise<void> => settings.set('snippets.library', next);
  return {
    library,
    newId: () => uuidv7(),
    async save(snippet) {
      const result = upsertSnippet(library.value, snippet);
      if (!result.ok) return result.error;
      await write(result.library);
      return null;
    },
    remove: (id) => write(removeSnippet(library.value, id)),
    async addImported(entries, connectionId) {
      const { library: next, added, skipped } = mergeImported(library.value, entries, connectionId, uuidv7);
      if (added > 0) await write(next);
      return { added, skipped };
    },
  };
}
