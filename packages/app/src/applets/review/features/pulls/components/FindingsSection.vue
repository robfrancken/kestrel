<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { Bug } from '@lucide/vue';
import { CommonButton, CommonProgress, CommonSwitch } from '@suite/ui-kit';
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
// by its title, step and counts, which open the finding view. Filing starts from a step's row.
const props = defineProps<{ session: ReviewSession }>();
const { t, locale } = useI18n();
const findings = useFindingsStore();

const readOnly = computed(() => props.session.state === 'superseded');
const tracking = computed(() => findings.tracking);
const step = computed(() => (tracking.value?.on ? tracking.value.step : null));
const line = computed(() =>
  tracking.value === null ? '' : trackingLine(tracking.value, t, (bytes) => sizeText(bytes, t, locale.value)),
);
const stepTitle = (stepId: string): string =>
  props.session.steps.find((each) => each.id === stepId)?.title ?? stepId;
</script>

<template>
  <section class="grid gap-2" :aria-label="t('review.finding.heading')" data-testid="review.findings">
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('review.finding.heading') }}</h3>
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
    <div v-if="tracking" class="flex flex-wrap items-center gap-2 text-xs" role="status">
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
    <p v-if="findings.findings.length === 0" class="text-text-3 text-xs" data-testid="review.findings.empty">
      <Bug class="mr-1 inline size-3" aria-hidden="true" />{{ t('review.finding.empty') }}
    </p>
    <ul v-else class="grid gap-1" data-testid="review.findings.list">
      <li
        v-for="finding in findings.findings"
        :key="finding.id"
        class="border-line flex min-w-0 items-center gap-2 rounded-[var(--suite-radius-card)] border px-2 py-1.5"
        :data-testid="`review.findings.${finding.id}`"
      >
        <div class="min-w-0 flex-1">
          <CommonButton
            variant="link"
            size="xs"
            class="h-auto max-w-full justify-start truncate p-0 text-sm"
            :data-testid="`review.findings.${finding.id}.open`"
            @click="findings.open(finding.id)"
            >{{ finding.title }}</CommonButton
          >
          <p class="text-text-3 truncate text-xs">
            {{ stepTitle(finding.stepId)
            }}{{ countsLine(finding.counts, t) ? ` · ${countsLine(finding.counts, t)}` : '' }}
          </p>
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
  </section>
</template>
