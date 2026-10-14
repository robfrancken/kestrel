<script setup lang="ts">
import { useShell } from '#app/shell/use-shell';
import { useOtherDialogOpen } from '#app/applets/database/features/connections/composables/other-dialog';
import {
  answerPrompt,
  usePromptsStore,
} from '#app/applets/database/features/connections/composables/prompts';
import { useConnectionsUiStore } from '#app/applets/database/features/connections/stores/ui';
import HostKeyPrompt from './HostKeyPrompt.vue';
import KeyboardInteractivePrompt from './KeyboardInteractivePrompt.vue';
import SecretPrompt from './SecretPrompt.vue';

// Shows the oldest open prompt; keyed by its id so each prompt gets a fresh dialog. A prompt of a connection the app
// opens on its own waits while another feature's dialog is open, so it never takes focus from what the user is doing.
const prompts = usePromptsStore();
const ui = useConnectionsUiStore();
const waits = (): boolean => prompts.current !== null && ui.opening?.background === true;
const otherDialog = useOtherDialogOpen(waits);
const ctx = useShell();
</script>

<template>
  <template v-if="prompts.current && !(waits() && otherDialog)">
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
      v-else-if="prompts.current.kind === 'keyboardInteractive'"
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
