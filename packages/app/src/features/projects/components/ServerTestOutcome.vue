<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import type { TestOutcome } from '../composables/servers';

// What a Server test found: the round trip, or why it failed. Nothing before a test has run.
defineProps<{ outcome: TestOutcome | null; testid: string }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="outcome?.ok" class="text-success text-sm" :data-testid="testid">
    {{ t('projects.servers.testOk', { ms: Math.round(outcome.roundTripMs) }) }}
  </p>
  <ErrorBlock v-else-if="outcome" :error="outcome.error" :title="t('projects.servers.testFailed')" />
</template>
