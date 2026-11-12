<script setup lang="ts">
import type { CodeRunOutcome } from '@suite/contracts';
import { CommonSpinner, CommonStatusLine } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { formatDuration } from '../composables/format';
import { runLens, summaryText, useSlowMs } from '../composables/lens';
import type { RunRecord } from '../stores/runs';

// The run's status line (run-code design §6, query-lens design §8; UI design pass, UI-5 board "ComRun"): while it
// runs, the time so far; then one sentence, after a dot in the outcome's tone: how it ended and how long it took, the
// lens summary when it queried, and what became of the data ("Finished in 301 ms · 3 queries · no data was changed").
// The PHP version the run used is the sentence's tooltip.
const props = defineProps<{ record: RunRecord | null; starting: boolean }>();
const { t } = useI18n();

const TONE: Record<CodeRunOutcome, 'success' | 'warning' | 'danger'> = {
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
const slowMs = useSlowMs();
const summary = computed(() => {
  const record = props.record;
  if (!record || record.output.queries.length === 0) return null;
  return summaryText(runLens(record, slowMs.value), t);
});
/**
 * What became of the data, by the run's level: Read-only changed none, a Dry run's were rolled back, Write kept them,
 * and an Apply committed the dry run's (or didn't). A run that failed to start says nothing about data.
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
      return 'kept';
  }
});
</script>

<template>
  <!-- Only the state is a live region: the ticking time beside it would be read out four times a second. -->
  <div
    class="text-text-2 flex min-h-6 shrink-0 items-center gap-2 text-[calc(var(--suite-ui-font-size)*13/14)] tabular-nums"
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
    <CommonStatusLine
      v-else-if="record && record.finished"
      :tone="TONE[record.finished.outcome]"
      class="min-w-0 text-[length:inherit]"
    >
      <span
        role="status"
        class="block"
        :title="
          record.finished.php ? t('code.status.php', { version: record.finished.php.version }) : undefined
        "
        data-testid="code.status.summary"
        ><I18nT
          :keypath="`code.status.outcome.${record.finished.outcome}`"
          tag="span"
          scope="global"
          :data-outcome="record.finished.outcome"
          data-testid="code.status.outcome"
          ><template #duration
            ><span data-testid="code.status.duration">{{
              formatDuration(record.finished.durationMs)
            }}</span></template
          ></I18nT
        ><template v-if="summary"
          >{{ ` ${t('code.status.separator')} `
          }}<span data-testid="code.status.lens">{{ summary }}</span></template
        ><template v-if="ending"
          >{{ ` ${t('code.status.separator')} `
          }}<span :data-testid="`code.status.${ending}`">{{ t(`code.status.${ending}`) }}</span></template
        ></span
      >
    </CommonStatusLine>
    <template v-else>
      <span class="text-text-3 truncate">{{ t('code.status.idle') }}</span>
      <ShortcutHint command-id="code.run" />
    </template>
  </div>
</template>
