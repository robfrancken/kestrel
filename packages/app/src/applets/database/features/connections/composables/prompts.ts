import type { PromptRequest, PromptResponse } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';

// The prompts the core sends this window (WP 1.11 scope item 5, spec 02 §2.12). `setup` listens for
// `prompt.request` and `prompt.cancelled`; the dialogs show the oldest open prompt. Every prompt settles: an
// answer, a cancel, closing its dialog, or the core cancelling it all take it off the queue. Requests carry no
// secrets, and answers are never kept. `confirm` prompts and Server secrets belong to the projects feature (suite
// integration §3.5, §4.3), so they never queue here.

export const usePromptsStore = defineStore('connections.prompts', () => {
  const queue = shallowRef<PromptRequest[]>([]);
  const current = computed(() => queue.value[0] ?? null);
  /**
   * Connections whose unknown host key the user turned down here: the open that asked fails with SSH_HOST_KEY_UNKNOWN,
   * which is their choice, not an error (composables/open.ts).
   */
  const rejectedHostKeys = new Set<string>();
  const add = (request: PromptRequest): void => {
    if (!queue.value.some((q) => q.promptId === request.promptId)) queue.value = [...queue.value, request];
  };
  const remove = (promptId: string): void => {
    queue.value = queue.value.filter((q) => q.promptId !== promptId);
  };
  const rejectHostKey = (connectionId: string): void => void rejectedHostKeys.add(connectionId);
  /** Whether the user turned down `connectionId`'s host key since the last call; clears it. */
  const takeRejectedHostKey = (connectionId: string): boolean => rejectedHostKeys.delete(connectionId);
  return { queue, current, add, remove, rejectHostKey, takeRejectedHostKey };
});

/** Whether this feature answers the prompt: not `confirm`, and not a Server's secret. */
export function isConnectionsPrompt(request: PromptRequest): boolean {
  return request.kind !== 'confirm' && !(request.kind === 'secret' && request.serverId !== null);
}

/** Starts listening; returns the function that stops. */
export function listenForPrompts(ctx: FeatureContext): () => void {
  const store = usePromptsStore();
  const offs = [
    ctx.core.on('prompt.request', (request) => {
      if (isConnectionsPrompt(request)) store.add(request);
    }),
    ctx.core.on('prompt.cancelled', ({ promptId }) => store.remove(promptId)),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/** Answers a prompt and closes its dialog. */
export async function answerPrompt(
  ctx: FeatureContext,
  promptId: string,
  response: PromptResponse,
): Promise<void> {
  const store = usePromptsStore();
  const request = store.queue.find((q) => q.promptId === promptId);
  if (
    request?.kind === 'hostKey' &&
    request.connectionId !== null &&
    response.kind === 'hostKey' &&
    response.decision === 'reject'
  )
    store.rejectHostKey(request.connectionId);
  store.remove(promptId);
  try {
    await ctx.core.prompts.respond({ promptId, response });
  } catch {
    // The core already gave up on it (timeout or cancel); the operation that asked reports that.
  }
}

/** What cancelling each kind of prompt answers. */
export function cancelResponse(request: PromptRequest): PromptResponse {
  switch (request.kind) {
    case 'hostKey':
      return { kind: 'hostKey', decision: 'reject' };
    case 'secret':
      return { kind: 'secret', value: null, remember: false };
    case 'keyboardInteractive':
      return { kind: 'keyboardInteractive', answers: null };
    case 'confirm':
      return { kind: 'confirm', confirmed: false };
  }
}
