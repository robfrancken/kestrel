<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useTabActions } from '../composables/tab-actions';
import type { StatusEvent } from '../stores/runs';

// What the safety levels stopped (query-lens design §5.2, §5.3), above the run's result or exception: a write the
// database refused in a Read-only run (with Dry run as the way out), a statement that would have ended the run's
// transaction, and a connection whose transaction ended under the run.
const HINTED = ['readOnlyBlocked', 'statementBlocked', 'protectionLost'] as const;
type Hinted = (typeof HINTED)[number];

const props = defineProps<{ statuses: readonly StatusEvent[] }>();
const { t } = useI18n();
const actions = useTabActions();

const hints = computed(() =>
  props.statuses.filter((status): status is StatusEvent & { code: Hinted } =>
    (HINTED as readonly string[]).includes(status.code),
  ),
);
</script>

<template>
  <div
    v-for="(hint, index) in hints"
    :key="index"
    class="bg-warning-soft text-text border-line-faint flex items-center gap-2 border-b px-3 py-1.5 text-xs"
    role="note"
    :data-testid="`code.hint.${hint.code}`"
  >
    <span class="min-w-0 flex-1">{{ t(`code.hint.${hint.code}`, { detail: hint.detail ?? '' }) }}</span>
    <CommonButton
      v-if="hint.code === 'readOnlyBlocked' && actions"
      variant="outline"
      size="xs"
      class="shrink-0"
      :data-testid="`code.hint.${hint.code}.dryRun`"
      @click="actions.dryRun()"
      >{{ t('code.refusal.dryRun') }}</CommonButton
    >
  </div>
</template>
