<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogAction,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { Failure } from '../failure';
import ErrorBlock from './ErrorBlock.vue';

// An engine error from an action the user started (a menu entry, a reveal, cancelling a job), shown in an ErrorBlock
// instead of a plain-text toast (spec 03 §8). Open while `failure` is set; closing clears it. An optional action
// offers the way out ("Reconnect").
defineProps<{ actionLabel?: string }>();
const emit = defineEmits<{ action: [] }>();
const failure = defineModel<Failure | null>('failure', { required: true });
const { t } = useI18n();

const open = computed({
  get: () => failure.value !== null,
  set: (value: boolean) => {
    if (!value) failure.value = null;
  },
});
</script>

<template>
  <CommonAlertDialog v-model:open="open">
    <CommonAlertDialogContent v-if="failure" data-testid="shared.errorDialog">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{ failure.title }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription class="sr-only">{{
          failure.error.message
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <ErrorBlock :error="failure.error" />
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel data-testid="shared.errorDialog.close">{{
          t('shell.dialog.close')
        }}</CommonAlertDialogCancel>
        <CommonAlertDialogAction
          v-if="actionLabel"
          data-testid="shared.errorDialog.action"
          @click="emit('action')"
          >{{ actionLabel }}</CommonAlertDialogAction
        >
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
