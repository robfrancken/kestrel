<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { Bug } from '@lucide/vue';
import { CommonButton, CommonCard, CommonMetaLine, CommonProgress, CommonSwitch } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { sizeText } from '../composables/evidence';
import { countsLine, trackingLine } from '../composables/findings';
import { useFindingsStore } from '../stores/findings';
import FileFindingDialog from './FileFindingDialog.vue';
import FindingView from './FindingView.vue';

// The session's findings (capture and snapshot design §8.3, §14; WP 14.14b): Track database changes with its estimate,
// the step snapshot's progress and Cancel while its job runs, and the findings filed from this session's steps, each
// by its title, step and counts, which open the finding view. Filing starts from a step's row. UI design pass v2, board
// AirSession: a side card, each finding a row with its title, then its step and counts in one quiet line.
const props = defineProps<{ session: ReviewSession }>();
const { t, locale } = useI18n();
const findings = useFindingsStore();

const readOnly = computed(() => props.session.state === 'superseded');
const tracking = computed(() => findings.tracking);
const step = computed(() => (tracking.value?.on ? tracking.value.step : null));
/**
 * The tracking line. Tracking needs a branch site run locally, so why it isn't available is said only for a session
 * testing on one (a site or an image), not for one at a URL or with no target yet (hunt 6, design call 7).
 */
const line = computed(() => {
  const shown = tracking.value;
  if (shown === null) return '';
  if (!shown.available && props.session.target.kind !== 'site' && props.session.target.kind !== 'image')
    return '';
  return trackingLine(shown, t, (bytes) => sizeText(bytes, t, locale.value));
});
const stepTitle = (stepId: string): string =>
  props.session.steps.find((each) => each.id === stepId)?.title ?? stepId;
/** The step's place in the checklist, for its chip ("Step 3"); null for a step that's gone. */
const stepNumber = (stepId: string): number | null => {
  const index = props.session.steps.findIndex((each) => each.id === stepId);
  return index < 0 ? null : index + 1;
};
</script>

<template>
  <CommonCard
    role="region"
    class="gap-2 px-2.5 py-4"
    :aria-label="t('review.finding.heading')"
    data-testid="review.findings"
  >
    <div class="flex flex-wrap items-center gap-2 px-1.5">
      <h3 class="text-text font-semibold">{{ t('review.finding.heading') }}</h3>
      <span class="flex-1" />
      <template v-if="tracking?.available">
        <CommonSwitch
          id="review-findings-track"
          :model-value="tracking.on"
          :disabled="readOnly"
          :title="readOnly ? t('review.why.superseded') : undefined"
          data-testid="review.findings.track"
          @update:model-value="(on: boolean) => findings.track(on)"
        />
        <label for="review-findings-track" class="text-text-2 text-xs">{{
          t('review.finding.tracking.label')
        }}</label>
      </template>
    </div>
    <div v-if="line" class="flex flex-wrap items-center gap-2 px-1.5 text-xs" role="status">
      <span class="text-text-3 min-w-0 flex-1" data-testid="review.findings.tracking">{{ line }}</span>
      <template v-if="step?.state === 'snapshotting'">
        <CommonProgress
          v-if="step.progress !== null"
          :model-value="Math.round(step.progress * 100)"
          class="w-24"
          :aria-label="t('review.finding.tracking.label')"
          data-testid="review.findings.progress"
        />
        <CommonButton
          v-if="step.jobId"
          size="xs"
          variant="outline"
          data-testid="review.findings.cancelSnapshot"
          @click="findings.cancelSnapshot()"
          >{{ t('review.finding.tracking.cancel') }}</CommonButton
        >
      </template>
    </div>
    <p
      v-if="findings.findings.length === 0"
      class="text-text-3 px-1.5 text-xs"
      data-testid="review.findings.empty"
    >
      <Bug class="mr-1 inline size-3" aria-hidden="true" />{{ t('review.finding.empty') }}
    </p>
    <ul v-else class="grid gap-0.5" data-testid="review.findings.list">
      <li
        v-for="finding in findings.findings"
        :key="finding.id"
        class="flex min-w-0 items-start gap-3 rounded-[9px] px-1.5 py-2"
        :data-testid="`review.findings.${finding.id}`"
      >
        <div class="grid min-w-0 flex-1 justify-items-start gap-1">
          <CommonButton
            variant="link"
            size="xs"
            class="text-text h-auto max-w-full justify-start truncate p-0 text-sm font-medium"
            :data-testid="`review.findings.${finding.id}.open`"
            @click="findings.open(finding.id)"
            >{{ finding.title }}</CommonButton
          >
          <CommonMetaLine class="text-xs">
            <span class="min-w-0 truncate" :title="stepTitle(finding.stepId)">{{
              stepNumber(finding.stepId) === null
                ? stepTitle(finding.stepId)
                : t('review.finding.stepChip', { n: stepNumber(finding.stepId) })
            }}</span>
            <span v-if="countsLine(finding.counts, t)" class="min-w-0 truncate">{{
              countsLine(finding.counts, t)
            }}</span>
          </CommonMetaLine>
        </div>
        <StatusPill
          v-if="finding.posted.length > 0"
          tone="success"
          :label="t('review.finding.postedPill', { n: finding.posted.length }, finding.posted.length)"
        />
      </li>
    </ul>
    <FileFindingDialog :session="session" />
    <FindingView :session="session" />
  </CommonCard>
</template>
