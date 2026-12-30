<script setup lang="ts">
import type { CodeRunOutcome } from '@suite/contracts';
import { Ban, Check, X } from '@lucide/vue';
import { CommonMetaLine, CommonSpinner } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { formatDuration } from '../composables/format';
import { countText, runLens, useSlowMs } from '../composables/lens';
import type { RunRecord } from '../stores/runs';

// How the run went (run-code design §6, query-lens design §8; UI design pass v2, board "ComRun"), at the head of the
// result card: while it runs, a spinner and the time so far; then an icon in the outcome's colour and one quiet line
// (calm-UI pass, 2026-12-29): the outcome in one word, a non-zero exit status, how long it took, the query count when
// it queried, and what became of the data ("Finished · 301 ms · 3 queries · Nothing changed"). The PHP version the run
// used is the line's tooltip.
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
const ICON_COLOUR = { success: 'text-success', danger: 'text-danger', warning: 'text-warning' } as const;
/** What became of the data, coloured only when it is news: a kept or applied change. */
const ENDING_COLOUR = {
  unchanged: undefined,
  rolledBack: undefined,
  notApplied: undefined,
  kept: 'text-warning',
  applied: 'text-warning',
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
  return countText(runLens(record, slowMs.value), t);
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
    class="text-text-2 flex min-h-7 min-w-0 flex-wrap items-center gap-2 text-[calc(var(--suite-ui-font-size)*13/14)] tabular-nums"
    data-testid="code.status"
  >
    <template v-if="starting">
      <CommonSpinner class="size-4" aria-hidden="true" />
      <span role="status" class="text-text font-semibold" data-testid="code.status.starting">{{
        t('code.status.starting')
      }}</span>
    </template>
    <template v-else-if="record && record.finished === null">
      <CommonSpinner class="size-4" aria-hidden="true" />
      <CommonMetaLine>
        <span role="status" class="text-text font-semibold">{{ t('code.status.running') }}</span>
        <span data-testid="code.status.elapsed">{{ elapsed }}</span>
      </CommonMetaLine>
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
      <component
        :is="ICON[TONE[record.finished.outcome]]"
        class="size-4 shrink-0"
        :class="ICON_COLOUR[TONE[record.finished.outcome]]"
        aria-hidden="true"
      />
      <CommonMetaLine>
        <span
          class="text-text font-semibold"
          :data-outcome="record.finished.outcome"
          data-testid="code.status.outcome"
          >{{ t(`code.status.outcome.${record.finished.outcome}`) }}</span
        >
        <!-- A non-zero exit status, such as 3 after exit(3); (spec 02 §5.ch): 0, or none at all, is a normal end. -->
        <span v-if="record.finished.exitCode" class="text-warning" data-testid="code.status.exitCode">{{
          t('code.status.exitCode', { code: record.finished.exitCode })
        }}</span>
        <span data-testid="code.status.duration">{{ formatDuration(record.finished.durationMs) }}</span>
        <span v-if="summary" class="min-w-0 truncate" data-testid="code.status.lens">{{ summary }}</span>
        <span v-if="ending" :class="ENDING_COLOUR[ending]" :data-testid="`code.status.${ending}`">{{
          t(`code.status.${ending}`)
        }}</span>
      </CommonMetaLine>
    </span>
    <template v-else>
      <span class="text-text-3 truncate">{{ t('code.status.idle') }}</span>
      <ShortcutHint command-id="code.run" />
    </template>
  </div>
</template>
