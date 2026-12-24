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

import type { ClosePrompt } from '../composables/close-prompt';

// "Close the tab with an open transaction?" with Commit, Roll back and Cancel (WP 2.3 item 6), or "Quit with an open
// transaction?" before the app quits (hunt 8 F1). It runs in the feature's own small app (see feature.ts), so the
// shell's translate function comes in as a prop.
const props = defineProps<{
  prompt: ClosePrompt;
  t: (key: string, params?: Record<string, unknown>) => string;
}>();
const request = computed(() => props.prompt.pending.value);
/** The strings for closing the tab, or for quitting. */
const keys = computed(() =>
  request.value?.quitting
    ? { title: 'quitTitle', message: 'quitMessage', commit: 'quitCommit', rollback: 'quitRollback' }
    : { title: 'title', message: 'message', commit: 'commit', rollback: 'rollback' },
);

function onOpen(open: boolean): void {
  // Escape or a click outside cancels.
  if (!open && request.value) props.prompt.answer('cancel');
}
function focusCancel(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="query.closeTransaction.cancel"]')?.focus();
}
</script>

<template>
  <CommonAlertDialog :open="request !== null" @update:open="onOpen">
    <CommonAlertDialogContent data-testid="query.closeTransaction" @open-auto-focus="focusCancel">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{ t(`query.closeTransaction.${keys.title}`) }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription>
          {{ t(`query.closeTransaction.${keys.message}`, { tab: request?.tabTitle ?? '' }) }}
        </CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="query.closeTransaction.cancel"
          @click="prompt.answer('cancel')"
        >
          {{ t('query.closeTransaction.cancel') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          data-testid="query.closeTransaction.rollback"
          @click="prompt.answer('rollback')"
        >
          {{ t(`query.closeTransaction.${keys.rollback}`) }}
        </CommonButton>
        <CommonButton data-testid="query.closeTransaction.commit" @click="prompt.answer('commit')">
          {{ t(`query.closeTransaction.${keys.commit}`) }}
        </CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
