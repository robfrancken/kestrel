<script setup lang="ts">
import type { PromptRequest } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

// A password or passphrase the core needs now (WP 1.11 scope item 5). The input is uncontrolled: its value is read
// once, when the user submits, and handed straight to the answer.
const props = defineProps<{ request: Extract<PromptRequest, { kind: 'secret' }> }>();
const emit = defineEmits<{ answer: [value: string | null, remember: boolean] }>();
const { t } = useI18n();
const remember = shallowRef(false);
const inputId = `connections-prompt-secret-${props.request.promptId}`;

function submit(): void {
  const input = document.getElementById(inputId) as HTMLInputElement | null;
  const value = input?.value ?? '';
  if (input) input.value = '';
  emit('answer', value, remember.value);
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', null, false)">
    <CommonDialogContent class="sm:max-w-md" data-testid="connections.prompt.secret">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ request.label }}</CommonDialogTitle>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="submit">
        <CommonInput
          :id="inputId"
          size="form"
          type="password"
          autocomplete="off"
          :aria-label="request.label"
          data-testid="connections.prompt.secret.input"
        />
        <div v-if="request.canRemember" class="flex items-center gap-2">
          <CommonCheckbox
            id="connections-prompt-secret-remember"
            v-model="remember"
            data-testid="connections.prompt.secret.remember"
          />
          <CommonLabel for="connections-prompt-secret-remember">{{
            t('connections.prompt.secret.remember')
          }}</CommonLabel>
        </div>
      </form>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="connections.prompt.secret.cancel"
          @click="emit('answer', null, false)"
          >{{ t('connections.prompt.cancel') }}</CommonButton
        >
        <CommonButton data-testid="connections.prompt.secret.submit" @click="submit">{{
          t('connections.prompt.continue')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
