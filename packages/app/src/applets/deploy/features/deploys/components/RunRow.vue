<script setup lang="ts">
import type { DeployRunSummary } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { formatDuration, runTone, shortSha, stepName } from '../composables/view';

// One run in the Activity list (deploy applet design §4.1): the commit, its subject (or Rollback), the state in words
// and colour (with the failed step), how long it took and when it started.
const props = defineProps<{ run: DeployRunSummary }>();
defineEmits<{ open: [] }>();
const { t } = useI18n();

const state = computed(() => {
  const label = t(`deploy.state.${props.run.state}`);
  const failed = props.run.failedStep;
  if (failed === null) return label;
  const name = stepName(failed);
  return t('deploy.activity.failedAt', {
    state: label,
    step: t(`deploy.step.${name.key}`, { n: name.n ?? 0 }),
  });
});
const took = computed(() => {
  const { startedAt, finishedAt } = props.run;
  const d = formatDuration(finishedAt === null ? null : Date.parse(finishedAt) - Date.parse(startedAt));
  return d === null ? '' : t('deploy.duration', d);
});
const subject = computed(() =>
  props.run.kind === 'rollback'
    ? t('deploy.activity.rollback', { release: props.run.releaseId ?? '' })
    : (props.run.commitSubject ?? props.run.branch ?? ''),
);
</script>

<template>
  <li>
    <button
      type="button"
      class="hover:bg-surface-3 focus-visible:ring-ring grid w-full grid-cols-[5rem_minmax(0,1fr)_auto_4.5rem_8rem] items-center gap-3 rounded-[var(--suite-radius-control)] px-3 py-1.5 text-left text-xs outline-none focus-visible:ring-2"
      :data-testid="`deploy.activity.row.${run.deployId}`"
      @click="$emit('open')"
    >
      <span class="text-text-2 font-mono">{{ shortSha(run.sha) || '—' }}</span>
      <span class="text-text truncate" :title="subject">{{ subject }}</span>
      <StatusPill :tone="runTone(run.state)" :label="state" />
      <span class="text-text-3 text-right tabular-nums">{{ took }}</span>
      <span class="text-text-3 text-right">{{ formatDateTime(run.startedAt) }}</span>
    </button>
  </li>
</template>
