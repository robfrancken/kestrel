<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
} from '@suite/ui-kit';
import { computed } from 'vue';

import type { SaveChangesPrompt } from '../close';

// "Save changes to orders.sql?" with Save, Don't save and Cancel (database 1.x §6.1), asked when a modified file tab
// closes. It runs in the feature's own small app (see feature.ts), so the shell's translate function comes in as a prop.
const props = defineProps<{
  prompt: SaveChangesPrompt;
  t: (key: string, params?: Record<string, unknown>) => string;
}>();
const request = computed(() => props.prompt.pending.value);

function onOpen(open: boolean): void {
  // Escape or a click outside cancels.
  if (!open && request.value) props.prompt.answer('cancel');
}
function focusSave(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="query.file.saveChanges.save"]')?.focus();
}
</script>

<template>
  <CommonAlertDialog :open="request !== null" @update:open="onOpen">
    <CommonAlertDialogContent data-testid="query.file.saveChanges" @open-auto-focus="focusSave">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>
          {{ t('query.file.saveChanges.title', { name: request?.tabTitle ?? '' }) }}
        </CommonAlertDialogTitle>
        <CommonAlertDialogDescription>{{ t('query.file.saveChanges.message') }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="query.file.saveChanges.cancel"
          @click="prompt.answer('cancel')"
        >
          {{ t('query.file.saveChanges.cancel') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          data-testid="query.file.saveChanges.discard"
          @click="prompt.answer('discard')"
        >
          {{ t('query.file.saveChanges.discard') }}
        </CommonButton>
        <CommonButton data-testid="query.file.saveChanges.save" @click="prompt.answer('save')">
          {{ t('query.file.saveChanges.save') }}
        </CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
