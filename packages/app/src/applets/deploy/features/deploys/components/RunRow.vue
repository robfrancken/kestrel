<script setup lang="ts">
import type { DeployRunSummary } from '@suite/contracts';
import { Check, LoaderCircle, Minus, X } from '@lucide/vue';
import { CommonBadge, CommonChip, CommonIconTile, CommonListRow, type CommonStatusTone } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { runTone, shortSha, stepName } from '../composables/view';

// One run in Recent deploys (deploy applet design §4.1 Activity; UI design pass v2, board OrbEnv): a status tile, its
// commit's subject (or the rollback's release), its SHA as a chip, a badge (Failed with its step, Live for the run
// whose release is live, Replaced for an older one that went out, else its state) and when it started. It opens the
// run.
const props = defineProps<{ run: DeployRunSummary; liveReleaseId: string | null }>();
defineEmits<{ open: [] }>();
const { t } = useI18n();

const TONES = { success: 'success', neutral: 'neutral', warning: 'warning', danger: 'danger' } as const;
const live = computed(() => props.run.releaseId !== null && props.run.releaseId === props.liveReleaseId);
const badge = computed((): { text: string; tone: CommonStatusTone } => {
  const { state, failedStep } = props.run;
  if (state === 'failed' && failedStep !== null) {
    const name = stepName(failedStep);
    return {
      text: t('deploy.activity.failedAt', {
        state: t('deploy.state.failed'),
        step: t(`deploy.step.${name.key}`, { n: name.n ?? 0 }),
      }),
      tone: 'danger',
    };
  }
  if (state === 'succeeded')
    return live.value
      ? { text: t('deploy.activity.live'), tone: 'success' }
      : { text: t('deploy.activity.replaced'), tone: 'neutral' };
  return { text: t(`deploy.state.${state}`), tone: TONES[runTone(state)] };
});
const icon = computed(() => {
  const { state } = props.run;
  if (state === 'failed') return X;
  if (state === 'succeeded') return Check;
  if (state === 'preparing' || state === 'running' || state === 'awaitingApproval') return LoaderCircle;
  return Minus;
});
const tileTone = computed((): CommonStatusTone =>
  props.run.state === 'succeeded' && !live.value ? 'neutral' : TONES[runTone(props.run.state)],
);
const subject = computed(() =>
  props.run.kind === 'rollback'
    ? t('deploy.activity.rollback', { release: props.run.releaseId ?? '' })
    : (props.run.commitSubject ?? props.run.branch ?? ''),
);
</script>

<template>
  <li>
    <CommonListRow
      interactive
      :title="subject"
      :data-testid="`deploy.activity.row.${run.deployId}`"
      @click="$emit('open')"
    >
      <template #lead>
        <CommonIconTile :size="32" :tone="tileTone"
          ><component :is="icon" aria-hidden="true"
        /></CommonIconTile>
      </template>
      <template #meta>
        <CommonChip mono>{{ shortSha(run.sha) || '—' }}</CommonChip>
      </template>
      <template #trailing>
        <CommonBadge :tone="badge.tone" :data-testid="`deploy.activity.row.${run.deployId}.state`">{{
          badge.text
        }}</CommonBadge>
        <span class="text-text-3 text-xs tabular-nums">{{ formatDateTime(run.startedAt) }}</span>
      </template>
    </CommonListRow>
  </li>
</template>
