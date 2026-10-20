import type { ChoicePrompt } from '../composables/close-prompt';
import type { FileBacking } from './backing';

// Closing a modified file tab (database 1.x §6.1, E11): "Save changes to orders.sql?" Save, Don't save or Cancel. It
// asks before the pending-edits and transaction questions. A save that fails or meets a newer disk version keeps the
// tab open; Don't save closes it with its text kept for Reopen closed tab.

export type SaveChoice = 'save' | 'discard' | 'cancel';
export type SaveChangesPrompt = ChoicePrompt<SaveChoice>;

/** Whether the tab may close as far as its file is concerned. */
export async function confirmFileClose(
  prompt: SaveChangesPrompt,
  file: FileBacking,
  name: string,
): Promise<boolean> {
  if (file.current() === null || !file.modified.value) return true;
  const choice = await prompt.ask(name);
  if (choice === 'cancel') return false;
  return choice === 'discard' || (await file.save()) === 'saved';
}
