<script setup lang="ts">
import { useShell } from '../../../shell/use-shell';
import { answerProjectsPrompt, useProjectsPromptsStore } from '../composables/prompts';
import ConfirmEnvironmentDialog from './ConfirmEnvironmentDialog.vue';
import ServerSecretDialog from './ServerSecretDialog.vue';

// Shows the oldest open prompt, keyed by its id so each gets a fresh dialog; the next waits until it settles.
const prompts = useProjectsPromptsStore();
const ctx = useShell();
</script>

<template>
  <template v-if="prompts.current">
    <ConfirmEnvironmentDialog
      v-if="prompts.current.kind === 'confirm'"
      :key="prompts.current.promptId"
      :request="prompts.current"
      @answer="
        (confirmed, typedText) =>
          prompts.current &&
          answerProjectsPrompt(ctx, prompts.current.promptId, {
            kind: 'confirm',
            confirmed,
            ...(typedText === undefined ? {} : { typedText }),
          })
      "
    />
    <ServerSecretDialog
      v-else
      :key="prompts.current.promptId"
      :request="prompts.current"
      @answer="
        (value, remember) =>
          prompts.current &&
          answerProjectsPrompt(ctx, prompts.current.promptId, { kind: 'secret', value, remember })
      "
    />
  </template>
</template>
