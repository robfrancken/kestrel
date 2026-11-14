<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import PolicyText from './PolicyText.vue';

// Turning AI on (WP 5.16 plan §3.8 item 1): the data policy, then Turn on or Cancel. Cancel leaves AI off. Focus starts
// on Cancel, as in every alert dialog.
defineProps<{ open: boolean }>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n();
</script>

<template>
  <CommonAlertDialog :open="open" @update:open="(next: boolean) => !next && emit('cancel')">
    <CommonAlertDialogContent v-if="open" data-testid="ai-settings.policy.dialog">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{ t('ai-settings.policy.title') }}</CommonAlertDialogTitle>
      </CommonAlertDialogHeader>
      <CommonAlertDialogDescription as-child><PolicyText class="text-text" /></CommonAlertDialogDescription>
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel data-testid="ai-settings.policy.cancel" @click="emit('cancel')">{{
          t('ai-settings.policy.cancel')
        }}</CommonAlertDialogCancel>
        <CommonButton data-testid="ai-settings.policy.confirm" @click="emit('confirm')">{{
          t('ai-settings.policy.confirm')
        }}</CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
