<script setup lang="ts">
import { useShell } from '../../../../../../shell/use-shell';
import { answerPrompt, usePromptsStore } from '../../composables/prompts';
import HostKeyPrompt from './HostKeyPrompt.vue';
import KeyboardInteractivePrompt from './KeyboardInteractivePrompt.vue';
import SecretPrompt from './SecretPrompt.vue';

// Shows the oldest open prompt; keyed by its id so each prompt gets a fresh dialog.
const prompts = usePromptsStore();
const ctx = useShell();
</script>

<template>
  <template v-if="prompts.current">
    <HostKeyPrompt
      v-if="prompts.current.kind === 'hostKey'"
      :key="prompts.current.promptId"
      :request="prompts.current"
      @answer="
        (decision) =>
          prompts.current && answerPrompt(ctx, prompts.current.promptId, { kind: 'hostKey', decision })
      "
    />
    <SecretPrompt
      v-else-if="prompts.current.kind === 'secret'"
      :key="prompts.current.promptId"
      :request="prompts.current"
      @answer="
        (value, remember) =>
          prompts.current && answerPrompt(ctx, prompts.current.promptId, { kind: 'secret', value, remember })
      "
    />
    <KeyboardInteractivePrompt
      v-else
      :key="prompts.current.promptId"
      :request="prompts.current"
      @answer="
        (answers) =>
          prompts.current &&
          answerPrompt(ctx, prompts.current.promptId, { kind: 'keyboardInteractive', answers })
      "
    />
  </template>
</template>
