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

import type { PendingChoice, TableTabController } from '../stores/table-tabs';

// Leaving changes behind (WP 2.2 item 6): closing the tab, or loading another page, sort or filter with changes
// still staged asks to commit them (opens the review), discard them, or cancel.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
const open = computed(() => props.controller.pendingPrompt.value !== null);

function choose(choice: PendingChoice): void {
  props.controller.pendingPrompt.value?.(choice);
}
</script>

<template>
  <CommonAlertDialog :open="open" @update:open="(value: boolean) => !value && choose('cancel')">
    <CommonAlertDialogContent data-testid="tableBrowser.pending">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>
          {{ t('tableBrowser.pending.title', { table: controller.payload.value.ref.name }) }}
        </CommonAlertDialogTitle>
        <CommonAlertDialogDescription>{{ t('tableBrowser.pending.message') }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonButton variant="secondary" data-testid="tableBrowser.pending.cancel" @click="choose('cancel')">
          {{ t('tableBrowser.pending.cancel') }}
        </CommonButton>
        <CommonButton
          variant="destructive"
          data-testid="tableBrowser.pending.discard"
          @click="choose('discard')"
        >
          {{ t('tableBrowser.pending.discard') }}
        </CommonButton>
        <CommonButton data-testid="tableBrowser.pending.commit" @click="choose('commit')">
          {{ t('tableBrowser.pending.commit') }}
        </CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
