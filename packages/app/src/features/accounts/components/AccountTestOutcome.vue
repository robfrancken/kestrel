<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { formatTime } from '../composables/labels';
import type { TestOutcome } from '../composables/test';

// What Test found for an account: who GitHub says it is and the requests left, or why it failed. Nothing before a
// test has run.
defineProps<{ outcome: TestOutcome | null; testid: string }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="outcome?.ok" class="text-success text-sm" :data-testid="testid">
    {{
      t('accounts.testOk', {
        login: outcome.login,
        remaining: outcome.remaining.toLocaleString(),
        time: formatTime(outcome.resetAt),
      })
    }}
  </p>
  <ErrorBlock v-else-if="outcome" :error="outcome.error" :title="t('accounts.testFailed')" />
</template>
