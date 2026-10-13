import { shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '../../../../../shell/types';
import { pendingResults } from './use-result-editing';

// Leaving staged result edits behind (WP 3.1, as WP 2.2 does for tables): closing the tab, or a run that would
// replace the results, asks to commit them (opens the review), discard them, or cancel.

export type PendingChoice = 'commit' | 'discard' | 'cancel';

const prompts = new Map<string, ShallowRef<((choice: PendingChoice) => void) | null>>();

/** Set while the tab asks what to do with pending edits; the tab component shows the dialog. */
export function pendingPromptFor(tabId: string): ShallowRef<((choice: PendingChoice) => void) | null> {
  let prompt = prompts.get(tabId);
  if (!prompt) {
    prompt = shallowRef(null);
    prompts.set(tabId, prompt);
  }
  return prompt;
}

export function disposePendingPrompt(tabId: string): void {
  prompts.get(tabId)?.value?.('cancel');
  prompts.delete(tabId);
}

/**
 * With pending edits among `resultIds` (all of the tab's results when omitted): asks to commit, discard or cancel.
 * Resolves true when the caller may go on; `show` brings a result's sub-tab forward for its review.
 */
export async function settlePendingEdits(
  ctx: FeatureContext,
  tabId: string,
  show: (resultId: string) => void,
  resultIds?: readonly string[],
): Promise<boolean> {
  const pending = pendingResults(tabId).filter((r) => !resultIds || resultIds.includes(r.resultId));
  const first = pending[0];
  if (!first) return true;
  // The dialog lives in the tab's component: bring the tab forward so it shows.
  const tab = ctx.tabs.find((t) => t.id === tabId);
  if (tab && ctx.tabs.active()?.id !== tabId) ctx.tabs.open(tab, { replaceId: tabId, activate: true });
  const prompt = pendingPromptFor(tabId);
  prompt.value?.('cancel');
  const choice = await new Promise<PendingChoice>((resolve) => {
    prompt.value = (picked) => {
      prompt.value = null;
      resolve(picked);
    };
  });
  if (choice === 'discard') {
    for (const result of pending) result.discard();
    return true;
  }
  if (choice === 'commit') {
    show(first.resultId);
    void first.review.start();
  }
  return false;
}
