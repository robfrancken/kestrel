import type { SqlEditorApi } from '@suite/sql-editor';

import { chordFromEvent, chordId } from '#app/services/keybindings';
import type { Shell } from '#app/shell/shell';

// WP 5.17 (plan §3.7.2): ⌘L asks the AI from the editor. CodeMirror binds the key to Select line, so the query tab
// hands it to `ai.ask` before the editor sees it, unless a suggestion shows (then the key is the suggestion's Retry)
// or `ai.ask` isn't enabled (AI off, or no assistant), when the editor keeps it.

export const AI_ASK_COMMAND = 'ai.ask';

/** Runs `ai.ask` for a key press in the tab's editor that is its chord; true when it did. */
export function handOffAiKey(
  event: KeyboardEvent,
  shell: Pick<Shell, 'keymap' | 'commands'>,
  editor: Pick<SqlEditorApi, 'suggestionShowing'> | null,
  tabId: string,
): boolean {
  const chord = shell.keymap.value.chordFor(AI_ASK_COMMAND);
  if (!chord || chordId(chordFromEvent(event)) !== chordId(chord)) return false;
  if (!shell.commands.enabled(AI_ASK_COMMAND) || editor?.suggestionShowing()) return false;
  event.preventDefault();
  event.stopPropagation();
  void shell.commands.run(AI_ASK_COMMAND, { tabId }, 'keybinding').catch(() => undefined);
  return true;
}
