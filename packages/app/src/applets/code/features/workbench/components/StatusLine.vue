<script setup lang="ts">
import type { CodeRunOutcome } from '@suite/contracts';
import { Ban, Check, X } from '@lucide/vue';
import { CommonBadge, CommonIconTile, CommonSpinner } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { formatDuration } from '../composables/format';
import { runLens, summaryText, useSlowMs } from '../composables/lens';
import type { RunRecord } from '../stores/runs';

// How the run went (run-code design §6, query-lens design §8; UI design pass v2, board "ComRun"), at the head of the
// result card: while it runs, a spinner and the time so far; then a tile in the outcome's tone and the outcome in one
// word, then badges: a non-zero exit status, how long it took, the lens summary when it queried, and what became of
// the data ("Finished · 301 ms · 3 queries · Nothing changed"). The PHP version the run used is the line's tooltip.
const props = defineProps<{ record: RunRecord | null; starting: boolean }>();
const { t } = useI18n();

type Tone = 'success' | 'warning' | 'danger';
const TONE: Record<CodeRunOutcome, Tone> = {
  ok: 'success',
  exception: 'danger',
  failed: 'danger',
  cancelled: 'warning',
  timeout: 'warning',
};

const ICON = { success: Check, danger: X, warning: Ban } as const;
/** What became of the data, as a badge's tone: only a kept or applied change is news. */
const ENDING_TONE = {
  unchanged: 'neutral',
  rolledBack: 'neutral',
  notApplied: 'neutral',
  kept: 'warning',
  applied: 'warning',
} as const;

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
const slowMs = useSlowMs();
const summary = computed(() => {
  const record = props.record;
  if (!record || record.output.queries.length === 0) return null;
  return summaryText(runLens(record, slowMs.value), t);
});
/**
 * What became of the data, by the run's level: Read-only changed none, a Dry run's were rolled back, Write kept the
 * writes its summary lists, and an Apply committed the dry run's (or didn't). A Write that wrote nothing changed
 * nothing, as Past runs says; one that threw before writing says nothing about data, nor does a run that failed to
 * start. Plain PHP has no writes summary, so it counts as no writes, as in Past runs.
 */
const ending = computed(() => {
  const record = props.record;
  if (!record?.finished) return null;
  if (record.level === 'apply') return record.output.applied ? 'applied' : 'notApplied';
  if (record.finished.outcome === 'failed') return null;
  switch (record.level) {
    case 'dryRun':
      return record.output.rolledBack ? 'rolledBack' : null;
    case 'readOnly':
      return 'unchanged';
    default:
      if ((record.output.writes?.length ?? 0) > 0) return 'kept';
      return record.finished.outcome === 'exception' ? null : 'unchanged';
  }
});
</script>

<template>
  <!-- Only the state is a live region: the ticking time beside it would be read out four times a second. -->
  <div
    class="text-text-2 flex min-h-7 min-w-0 flex-wrap items-center gap-2.5 text-[calc(var(--suite-ui-font-size)*13/14)] tabular-nums"
    data-testid="code.status"
  >
    <template v-if="starting">
      <CommonIconTile :size="30"><CommonSpinner aria-hidden="true" /></CommonIconTile>
      <span role="status" class="text-text font-semibold" data-testid="code.status.starting">{{
        t('code.status.starting')
      }}</span>
    </template>
    <template v-else-if="record && record.finished === null">
      <CommonIconTile :size="30"><CommonSpinner aria-hidden="true" /></CommonIconTile>
      <span role="status" class="text-text font-semibold">{{ t('code.status.running') }}</span>
      <CommonBadge tone="neutral" :dot="false" class="font-mono" data-testid="code.status.elapsed">{{
        elapsed
      }}</CommonBadge>
    </template>
    <span
      v-else-if="record && record.finished"
      role="status"
      class="flex min-w-0 flex-wrap items-center gap-2"
      :title="
        record.finished.php ? t('code.status.php', { version: record.finished.php.version }) : undefined
      "
      data-testid="code.status.summary"
    >
      <CommonIconTile :size="30" :tone="TONE[record.finished.outcome]" class="me-0.5">
        <component :is="ICON[TONE[record.finished.outcome]]" aria-hidden="true" />
      </CommonIconTile>
      <span
        class="text-text font-semibold"
        :data-outcome="record.finished.outcome"
        data-testid="code.status.outcome"
        >{{ t(`code.status.outcome.${record.finished.outcome}`) }}</span
      >
      <!-- A non-zero exit status, such as 3 after exit(3); (spec 02 §5.ch): 0, or none at all, is a normal end. -->
      <CommonBadge
        v-if="record.finished.exitCode"
        tone="warning"
        :dot="false"
        class="font-mono"
        data-testid="code.status.exitCode"
        >{{ t('code.status.exitCode', { code: record.finished.exitCode }) }}</CommonBadge
      >
      <CommonBadge
        :tone="record.finished.outcome === 'ok' ? 'success' : 'neutral'"
        :dot="false"
        data-testid="code.status.duration"
        >{{ formatDuration(record.finished.durationMs) }}</CommonBadge
      >
      <CommonBadge v-if="summary" tone="neutral" :dot="false" class="min-w-0" data-testid="code.status.lens"
        ><span class="truncate">{{ summary }}</span></CommonBadge
      >
      <CommonBadge v-if="ending" :tone="ENDING_TONE[ending]" :data-testid="`code.status.${ending}`">{{
        t(`code.status.${ending}`)
      }}</CommonBadge>
    </span>
    <template v-else>
      <span class="text-text-3 truncate">{{ t('code.status.idle') }}</span>
      <ShortcutHint command-id="code.run" />
    </template>
  </div>
</template>
