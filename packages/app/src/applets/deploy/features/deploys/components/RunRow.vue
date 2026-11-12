<script setup lang="ts">
import type { DeployRunSummary } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { formatDuration, runTone, shortSha, stepName, type Tone } from '../composables/view';

// One run in Recent deploys (deploy applet design §4.1; UI design pass, board OrbEnv): its subject (or Rollback) and
// commit, then its state in words, in its colour (with the failed step), when it started and how long it took.
const props = defineProps<{ run: DeployRunSummary }>();
defineEmits<{ open: [] }>();
const { t } = useI18n();

const TONES: Record<Tone, string> = {
  success: 'text-text-2',
  neutral: 'text-text-2',
  warning: 'text-warning',
  danger: 'text-danger',
};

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
  <li class="border-line-faint border-b">
    <button
      type="button"
      class="hover:bg-surface-3 focus-visible:ring-ring -mx-2 flex min-h-[46px] w-[calc(100%+1rem)] items-center gap-4 rounded-[var(--suite-radius-control)] px-2 py-2 text-left text-sm outline-none focus-visible:ring-2"
      :data-testid="`deploy.activity.row.${run.deployId}`"
      @click="$emit('open')"
    >
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-text truncate" :title="subject">{{ subject }}</span>
        <span class="text-text-3 font-mono text-xs">{{ shortSha(run.sha) || '—' }}</span>
      </span>
      <span class="shrink-0 text-right text-xs" :class="TONES[runTone(run.state)]">{{
        t('deploy.page.stateAt', { state, time: formatDateTime(run.startedAt) })
      }}</span>
      <span v-if="took" class="text-text-3 w-14 shrink-0 text-right text-xs tabular-nums">{{ took }}</span>
    </button>
  </li>
</template>
