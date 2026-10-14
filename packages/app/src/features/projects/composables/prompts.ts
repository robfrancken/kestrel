import type { PromptRequest, PromptResponse } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '../../../shell/types';

// The prompts this feature answers (suite integration §3.5, §4.3): `confirm` before a risky action in a protected
// environment, and a Server's secret. The connections feature answers the others. They work whatever `labs.projects`
// says, since the core may ask at any time. Like the connections feature's prompts, the oldest open one shows, and
// every prompt settles: an answer, a cancel, closing its dialog, or the core cancelling it. Answers are never kept.

export type ProjectsPrompt =
  | Extract<PromptRequest, { kind: 'confirm' }>
  | (Extract<PromptRequest, { kind: 'secret' }> & { serverId: string });

/** Whether this feature answers the prompt. */
export function isProjectsPrompt(request: PromptRequest): request is ProjectsPrompt {
  return request.kind === 'confirm' || (request.kind === 'secret' && request.serverId !== null);
}

export const useProjectsPromptsStore = defineStore('projects.prompts', () => {
  const queue = shallowRef<ProjectsPrompt[]>([]);
  const current = computed(() => queue.value[0] ?? null);
  const add = (request: ProjectsPrompt): void => {
    if (!queue.value.some((q) => q.promptId === request.promptId)) queue.value = [...queue.value, request];
  };
  const remove = (promptId: string): void => {
    queue.value = queue.value.filter((q) => q.promptId !== promptId);
  };
  return { queue, current, add, remove };
});

/** Starts listening; returns the function that stops. */
export function listenForProjectsPrompts(ctx: FeatureContext): () => void {
  const store = useProjectsPromptsStore();
  const offs = [
    ctx.core.on('prompt.request', (request) => {
      if (isProjectsPrompt(request)) store.add(request);
    }),
    ctx.core.on('prompt.cancelled', ({ promptId }) => store.remove(promptId)),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/** Answers a prompt and closes its dialog. */
export async function answerProjectsPrompt(
  ctx: FeatureContext,
  promptId: string,
  response: PromptResponse,
): Promise<void> {
  useProjectsPromptsStore().remove(promptId);
  try {
    await ctx.core.prompts.respond({ promptId, response });
  } catch {
    // The core already gave up on it (timeout or cancel); the action that asked reports that.
  }
}
