<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { Trash2 } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { sha7 } from '../composables/model';
import { useFindingsStore } from '../stores/findings';
import { useReviewWindowStore } from '../stores/window';
import FindingDiff from './FindingDiff.vue';
import FindingPost from './FindingPost.vue';
import FindingRecords from './FindingRecords.vue';

// A finding (capture and snapshot design §8.3; WP 14.14b): what the tester wrote, the step, the commit and the address,
// its screenshot and capture (Show capture opens the capture viewer while the capture is kept), the site's records of
// the step's requests, the step's database diff, and posting it. review.openFinding opens this view and nothing more.
// Everything shown came from the site, the page or the database: text only.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const findings = useFindingsStore();
const windows = useReviewWindowStore();

const finding = computed(() => findings.viewing);
const open = computed({
  get: () => finding.value !== null,
  set: (value: boolean) => {
    if (!value) findings.close();
  },
});
const stepTitle = computed(() => {
  const stepId = finding.value?.stepId ?? '';
  return props.session.steps.find((each) => each.id === stepId)?.title ?? stepId;
});
// Only a finding of the session on screen is posted or removed from here.
const readOnly = computed(
  () => props.session.state === 'superseded' || finding.value?.sessionId !== props.session.id,
);
const capture = computed(() => windows.captures.find((kept) => kept.id === finding.value?.captureId) ?? null);
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-3xl" data-testid="review.finding.view">
      <CommonDialogHeader v-if="finding">
        <CommonDialogTitle data-testid="review.finding.view.title">{{ finding.title }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="review.finding.view.caption">{{
          t('review.finding.view.caption', { step: stepTitle, sha: sha7(finding.sha) })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div v-if="finding" class="grid min-h-0 flex-1 content-start gap-4 overflow-auto">
        <p
          v-if="finding.url"
          class="text-text-3 font-mono text-xs break-all"
          data-testid="review.finding.view.url"
        >
          {{ finding.url }}
        </p>
        <p
          v-if="finding.description"
          class="text-text text-sm break-words whitespace-pre-wrap"
          data-testid="review.finding.view.description"
        >
          {{ finding.description }}
        </p>
        <div
          class="text-text-2 flex flex-wrap items-center gap-3 text-xs"
          data-testid="review.finding.view.evidence"
        >
          <span>{{
            t(
              finding.evidenceId === null
                ? 'review.finding.view.noScreenshot'
                : 'review.finding.view.screenshot',
            )
          }}</span>
          <CommonButton
            v-if="capture"
            size="xs"
            variant="ghost"
            data-testid="review.finding.view.capture"
            @click="windows.view(capture)"
            >{{ t('review.finding.view.capture') }}</CommonButton
          >
          <span v-else>{{
            t(
              finding.captureId === null
                ? 'review.finding.view.noCapture'
                : 'review.finding.view.captureKept',
            )
          }}</span>
        </div>
        <FindingRecords :finding="finding" />
        <FindingDiff :finding="finding" />
        <FindingPost :finding="finding" :read-only="readOnly" />
      </div>
      <CommonDialogFooter class="items-center gap-2">
        <CommonButton
          v-if="finding && !readOnly"
          variant="outline"
          data-testid="review.finding.remove"
          @click="findings.remove()"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('review.finding.remove') }}
        </CommonButton>
        <CommonButton data-testid="review.finding.close" @click="open = false">{{
          t('review.finding.close')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
