<script setup lang="ts">
import type { SuiteError } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonAlertTitle } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';

// An error from a write path: a read-only connection's rejection gets words that say what to change; anything else
// shows as the error it is.
defineProps<{ error: SuiteError; testId: string; readOnlyText: string }>();
const { t } = useI18n();
</script>

<template>
  <CommonAlert
    v-if="error.code === 'READ_ONLY_VIOLATION'"
    variant="destructive"
    :data-testid="`${testId}.readOnly`"
  >
    <CommonAlertTitle>{{ t('transfer.readOnly.title') }}</CommonAlertTitle>
    <CommonAlertDescription>{{ readOnlyText }}</CommonAlertDescription>
  </CommonAlert>
  <ErrorBlock v-else :error="error" :data-testid="`${testId}.error`" />
</template>
