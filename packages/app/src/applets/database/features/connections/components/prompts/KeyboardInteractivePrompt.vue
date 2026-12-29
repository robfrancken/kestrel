<script setup lang="ts">
import type { PromptRequest } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// SSH keyboard-interactive authentication (WP 1.11 scope item 5): the server's questions, masked unless it asks
// for echo. Answers are read from the inputs once, on submit.
const props = defineProps<{ request: Extract<PromptRequest, { kind: 'keyboardInteractive' }> }>();
const emit = defineEmits<{ answer: [answers: string[] | null] }>();
const { t } = useI18n();
const idOf = (index: number): string => `connections-prompt-ki-${props.request.promptId}-${index}`;

function submit(): void {
  const answers = props.request.prompts.map((_, index) => {
    const input = document.getElementById(idOf(index)) as HTMLInputElement | null;
    const value = input?.value ?? '';
    if (input) input.value = '';
    return value;
  });
  emit('answer', answers);
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', null)">
    <CommonDialogContent class="sm:max-w-md" data-testid="connections.prompt.keyboardInteractive">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          request.name || t('connections.prompt.keyboardInteractive.title')
        }}</CommonDialogTitle>
        <CommonDialogDescription v-if="request.instructions">{{
          request.instructions
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="submit">
        <div v-for="(item, index) in request.prompts" :key="index" class="grid gap-1">
          <CommonLabel :for="idOf(index)">{{ item.prompt }}</CommonLabel>
          <CommonInput
            :id="idOf(index)"
            size="form"
            :type="item.echo ? 'text' : 'password'"
            autocomplete="off"
            :data-testid="`connections.prompt.keyboardInteractive.answer.${index}`"
            @keydown.enter.prevent="submit"
          />
        </div>
      </form>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="connections.prompt.keyboardInteractive.cancel"
          @click="emit('answer', null)"
          >{{ t('connections.prompt.cancel') }}</CommonButton
        >
        <CommonButton data-testid="connections.prompt.keyboardInteractive.submit" @click="submit">{{
          t('connections.prompt.continue')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
