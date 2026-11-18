<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { testLine, type TestOutcome } from '../composables/test';

// What Test found for an account: who the code host says it is and the requests left (when the host says), or why it
// failed. Nothing before a test has run.
defineProps<{ outcome: TestOutcome | null; testid: string }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="outcome?.ok" class="text-success text-sm" :data-testid="testid">
    {{ t(testLine(outcome).key, testLine(outcome).params) }}
  </p>
  <ErrorBlock v-else-if="outcome" :error="outcome.error" :title="t('accounts.testFailed')" />
</template>
