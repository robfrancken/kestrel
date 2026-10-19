<script setup lang="ts">
import type { CodeRunOutcome } from '@suite/contracts';
import { CommonSpinner } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDuration } from '../composables/format';
import { runLens, summaryText, useSlowMs } from '../composables/lens';
import type { RunRecord } from '../stores/runs';

// The run's status line (run-code design §6, query-lens design §8): while it runs, the time so far; then its outcome,
// level, duration, PHP version, where it ran, the lens summary when it queried, and whether it was rolled back,
// applied or not applied.
const props = defineProps<{ record: RunRecord | null; starting: boolean; targetLabel: string }>();
const { t } = useI18n();

const TONE: Record<CodeRunOutcome, 'success' | 'warning' | 'neutral' | 'danger'> = {
  ok: 'success',
  exception: 'danger',
  failed: 'danger',
  cancelled: 'warning',
  timeout: 'warning',
};

const running = computed(() => props.record !== null && props.record.finished === null);
const now = shallowRef(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
watch(
  running,
  (value) => {
    if (timer !== null) clearInterval(timer);
    timer = value ? setInterval(() => (now.value = Date.now()), 250) : null;
    now.value = Date.now();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer);
});
const elapsed = computed(() =>
  props.record ? formatDuration(Math.max(0, now.value - props.record.startedAt)) : '',
);
const separator = 'text-text-3';
const slowMs = useSlowMs();
const summary = computed(() => {
  const record = props.record;
  if (!record || record.output.queries.length === 0) return null;
  return summaryText(runLens(record, slowMs.value), t);
});
/** What became of the run's transaction: rolled back, or an Apply's commit (applied, or not). */
const ending = computed(() => {
  const record = props.record;
  if (!record) return null;
  if (record.level === 'apply') return record.output.applied ? 'applied' : 'notApplied';
  return record.output.rolledBack ? 'rolledBack' : null;
});
</script>

<template>
  <!-- Only the state is a live region: the ticking time beside it would be read out four times a second. -->
  <div
    class="border-line text-text-2 flex h-8 shrink-0 items-center gap-2 overflow-hidden border-t px-3 text-xs whitespace-nowrap tabular-nums"
    data-testid="code.status"
  >
    <template v-if="starting">
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      <span role="status" data-testid="code.status.starting">{{ t('code.status.starting') }}</span>
    </template>
    <template v-else-if="record && record.finished === null">
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      <span role="status">{{ t('code.status.running') }}</span>
      <span class="font-mono" data-testid="code.status.elapsed">{{ elapsed }}</span>
    </template>
    <span
      v-else-if="record && record.finished"
      role="status"
      class="flex min-w-0 items-center gap-2"
      data-testid="code.status.summary"
    >
      <StatusPill
        :tone="TONE[record.finished.outcome]"
        :label="t(`code.outcome.${record.finished.outcome}`)"
        data-testid="code.status.outcome"
      />
      <span class="shrink-0" data-testid="code.status.level">{{ t(`code.level.${record.level}`) }}</span>
      <span :class="separator" aria-hidden="true">{{ t('code.status.separator') }}</span>
      <span class="shrink-0 font-mono" data-testid="code.status.duration">{{
        formatDuration(record.finished.durationMs)
      }}</span>
      <template v-if="record.finished.php">
        <span :class="separator" aria-hidden="true">{{ t('code.status.separator') }}</span>
        <span class="shrink-0" data-testid="code.status.php">{{
          t('code.status.php', { version: record.finished.php.version })
        }}</span>
      </template>
      <span :class="separator" aria-hidden="true">{{ t('code.status.separator') }}</span>
      <span class="min-w-8 truncate" data-testid="code.status.target">{{ targetLabel }}</span>
      <template v-if="summary">
        <span :class="separator" aria-hidden="true">{{ t('code.status.separator') }}</span>
        <span class="min-w-0 shrink-[4] truncate" data-testid="code.status.lens">{{ summary }}</span>
      </template>
      <template v-if="ending">
        <span :class="separator" aria-hidden="true">{{ t('code.status.separator') }}</span>
        <span class="shrink-0" :data-testid="`code.status.${ending}`">{{ t(`code.status.${ending}`) }}</span>
      </template>
    </span>
    <template v-else>
      <span class="text-text-3 truncate">{{ t('code.status.idle') }}</span>
      <ShortcutHint command-id="code.run" />
    </template>
  </div>
</template>
