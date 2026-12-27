<script setup lang="ts">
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

import type { ProjectsPrompt } from '../composables/prompts';

// A Server's password or passphrase the core needs now (suite integration §3.5). The input is uncontrolled: its value
// is read once, when the user submits, and handed straight to the answer; nothing keeps it.
const props = defineProps<{ request: Extract<ProjectsPrompt, { kind: 'secret' }> }>();
const emit = defineEmits<{ answer: [value: string | null, remember: boolean] }>();
const { t } = useI18n();
const remember = shallowRef(false);
const inputId = `projects-prompt-secret-${props.request.promptId}`;
const rememberId = `${inputId}-remember`;

function submit(): void {
  const input = document.getElementById(inputId) as HTMLInputElement | null;
  const value = input?.value ?? '';
  if (input) input.value = '';
  emit('answer', value, remember.value);
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', null, false)">
    <CommonDialogContent class="sm:max-w-md" data-testid="projects.prompt.secret">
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
          data-testid="projects.prompt.secret.input"
        />
        <div v-if="request.canRemember" class="flex items-center gap-2">
          <CommonCheckbox :id="rememberId" v-model="remember" data-testid="projects.prompt.secret.remember" />
          <CommonLabel :for="rememberId">{{ t('projects.prompt.remember') }}</CommonLabel>
        </div>
      </form>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="projects.prompt.secret.cancel"
          @click="emit('answer', null, false)"
          >{{ t('projects.prompt.cancel') }}</CommonButton
        >
        <CommonButton data-testid="projects.prompt.secret.submit" @click="submit">{{
          t('projects.prompt.continue')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
