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
import { useI18n } from 'vue-i18n';

import { pendingPromptFor, type PendingChoice } from './pending';

// Leaving staged result edits behind (WP 3.1): commit them (opens the review), discard them, or cancel.
const props = defineProps<{ tabId: string }>();
const { t } = useI18n();
const prompt = pendingPromptFor(props.tabId);
const open = computed(() => prompt.value !== null);

function choose(choice: PendingChoice): void {
  prompt.value?.(choice);
}
</script>

<template>
  <CommonAlertDialog :open="open" @update:open="(value: boolean) => !value && choose('cancel')">
    <CommonAlertDialogContent data-testid="query.edits.pending">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{ t('query.edits.leave.title') }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription>{{ t('query.edits.leave.message') }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonButton variant="secondary" data-testid="query.edits.pending.cancel" @click="choose('cancel')">
          {{ t('query.edits.leave.cancel') }}
        </CommonButton>
        <CommonButton
          variant="destructive"
          data-testid="query.edits.pending.discard"
          @click="choose('discard')"
        >
          {{ t('query.edits.leave.discard') }}
        </CommonButton>
        <CommonButton data-testid="query.edits.pending.commit" @click="choose('commit')">
          {{ t('query.edits.leave.commit') }}
        </CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
