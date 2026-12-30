<script setup lang="ts">
import type { DeployRunSummary } from '@suite/contracts';
import { CommonBadge, CommonListRow, type CommonStatusTone } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { runTone, shortSha, stepName } from '../composables/view';

// One run in Recent deploys (deploy applet design §4.1 Activity; UI design pass v2, board OrbEnv): its
// commit's subject (or the rollback's release), its SHA in grey, a badge (Failed with its step, Live for the run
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
      <!-- UI hunt 2026-11-15: in a narrow card the title truncated to a few letters and the badge covered the commit:
           the title says itself on hover, the commit clips inside its column, and the badge sits over the time. -->
      <template #title>
        <span :title="subject" :data-testid="`deploy.activity.row.${run.deployId}.title`">{{ subject }}</span>
      </template>
      <template #meta>
        <span class="text-text-3 max-w-full truncate font-mono text-xs" translate="no">{{
          shortSha(run.sha) || '—'
        }}</span>
      </template>
      <template #trailing>
        <span class="flex flex-col items-end gap-1">
          <CommonBadge :tone="badge.tone" :data-testid="`deploy.activity.row.${run.deployId}.state`">{{
            badge.text
          }}</CommonBadge>
          <span class="text-text-3 text-xs tabular-nums">{{ formatDateTime(run.startedAt) }}</span>
        </span>
      </template>
    </CommonListRow>
  </li>
</template>
