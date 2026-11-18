<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { Activity, Camera, Lock, Play, Trash2, TriangleAlert, VideoOff } from '@lucide/vue';
import {
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { sha7 } from '../composables/model';
import { useHostText } from '../composables/nouns';
import { useEvidenceStore } from '../stores/evidence';
import { useFindingsStore } from '../stores/findings';
import { useReviewWindowStore } from '../stores/window';
import FindingDiff from './FindingDiff.vue';
import FindingPost from './FindingPost.vue';
import FindingRecords from './FindingRecords.vue';

// A finding (capture and snapshot design §8.3; WP 14.14b; UI design pass v2, board AirFindings): an alert tile, its
// title and "Step 3 · #128"; what the tester wrote; the facts as chips (the address, the commit); its evidence as three
// tiles (the screenshot, which opens the viewer; the network log, its request count, which goes to the records; the
// review window's capture, dark with play, which opens the capture viewer while it's kept); the site's records of the
// step's requests, the step's database diff, posting it, and one grey line on what stays on this computer. review.openFinding opens this view and nothing more.
// Everything shown came from the site, the page or the database: text only.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const ht = useHostText();
const findings = useFindingsStore();
const evidence = useEvidenceStore();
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
const stepNumber = computed(() => {
  const index = props.session.steps.findIndex((each) => each.id === finding.value?.stepId);
  return index < 0 ? null : index + 1;
});
const screenshot = computed(
  () => evidence.items.find((item) => item.id === finding.value?.evidenceId) ?? null,
);
/** The network log tile goes to the records below. */
function showRecords(): void {
  document.getElementById('review-finding-records')?.scrollIntoView({ block: 'start' });
}
// The evidence tiles: a 4:2.6 picture-sized button, light, or dark for a recording.
const TILE =
  'focus-visible:ring-ring grid aspect-[4/2.6] w-full place-items-center rounded-[10px] outline-none focus-visible:ring-2 disabled:cursor-default';
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="flex max-h-[90vh] flex-col gap-4 sm:max-w-3xl"
      data-testid="review.finding.view"
    >
      <CommonDialogHeader v-if="finding" class="flex-row items-center gap-3 text-left">
        <CommonIconTile :size="36" tone="danger"><TriangleAlert aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-0.5">
          <CommonDialogTitle data-testid="review.finding.view.title">{{ finding.title }}</CommonDialogTitle>
          <span class="text-text-3 text-xs" aria-hidden="true">{{
            stepNumber === null
              ? ht('review.pull.number', { n: session.number })
              : t('review.finding.view.where', {
                  step: stepNumber,
                  number: ht('review.pull.number', { n: session.number }),
                })
          }}</span>
          <CommonDialogDescription class="sr-only" data-testid="review.finding.view.caption">{{
            t('review.finding.view.caption', { step: stepTitle, sha: sha7(finding.sha) })
          }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <div v-if="finding" class="grid min-h-0 flex-1 content-start gap-4 overflow-auto">
        <p
          v-if="finding.description"
          class="text-text text-sm break-words whitespace-pre-wrap"
          data-testid="review.finding.view.description"
        >
          {{ finding.description }}
        </p>
        <div class="bg-surface-2 flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2.5">
          <CommonChip :title="stepTitle">{{ stepTitle }}</CommonChip>
          <CommonChip mono>{{ sha7(finding.sha) }}</CommonChip>
          <CommonChip
            v-if="finding.url"
            mono
            class="min-w-0"
            :title="finding.url"
            data-testid="review.finding.view.url"
            ><span class="truncate">{{ finding.url }}</span></CommonChip
          >
        </div>
        <div class="grid grid-cols-3 gap-3" data-testid="review.finding.view.evidence">
          <div class="grid gap-1.5">
            <button
              type="button"
              :class="[TILE, 'from-surface-3 to-surface-2 text-text-2 bg-gradient-to-br']"
              :disabled="screenshot === null"
              :aria-label="t('review.finding.view.openScreenshot')"
              data-testid="review.finding.view.screenshotTile"
              @click="screenshot && evidence.view(screenshot)"
            >
              <Camera class="size-5" aria-hidden="true" />
            </button>
            <span class="text-text text-sm font-medium">{{ t('review.finding.view.screenshotTitle') }}</span>
            <span class="text-text-3 text-xs">{{
              t(
                finding.evidenceId === null
                  ? 'review.finding.view.noScreenshot'
                  : 'review.finding.view.screenshot',
              )
            }}</span>
          </div>
          <div class="grid gap-1.5">
            <button
              type="button"
              :class="[TILE, 'from-surface-3 to-surface-2 text-text-2 bg-gradient-to-br']"
              :disabled="finding.requests.length === 0"
              :aria-label="t('review.finding.view.showRecords')"
              data-testid="review.finding.view.networkTile"
              @click="showRecords"
            >
              <Activity class="size-5" aria-hidden="true" />
            </button>
            <span class="text-text text-sm font-medium">{{ t('review.finding.view.networkTitle') }}</span>
            <span class="text-text-3 text-xs">{{
              t('review.finding.view.requests', { n: finding.requests.length }, finding.requests.length)
            }}</span>
          </div>
          <div class="grid gap-1.5">
            <!-- Dark with play only while there is a capture to view (hunt 6, design call 12). -->
            <button
              type="button"
              :class="[
                TILE,
                capture === null
                  ? 'from-surface-3 to-surface-2 text-text-3 bg-gradient-to-br'
                  : 'bg-primary text-primary-foreground',
              ]"
              :disabled="capture === null"
              :aria-label="t('review.finding.view.capture')"
              data-testid="review.finding.view.capture"
              @click="capture && windows.view(capture)"
            >
              <Play v-if="capture" class="size-5" aria-hidden="true" />
              <VideoOff v-else class="size-5" aria-hidden="true" />
            </button>
            <span class="text-text text-sm font-medium">{{ t('review.finding.view.captureTitle') }}</span>
            <span class="text-text-3 text-xs">{{
              t(
                finding.captureId === null
                  ? 'review.finding.view.noCapture'
                  : 'review.finding.view.captureKept',
              )
            }}</span>
          </div>
        </div>
        <div id="review-finding-records" class="grid gap-4">
          <FindingRecords :finding="finding" />
        </div>
        <FindingDiff :finding="finding" />
        <FindingPost :finding="finding" :read-only="readOnly" />
        <p
          class="bg-surface-2 text-text-2 flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs"
          data-testid="review.finding.view.privacy"
        >
          <Lock class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          {{ t('review.finding.view.privacy') }}
        </p>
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
