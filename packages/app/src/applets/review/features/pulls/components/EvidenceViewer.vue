<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { ChevronLeft, ChevronRight, ClipboardCopy, Trash2 } from '@lucide/vue';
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

import { sizeText } from '../composables/evidence';
import { useEvidenceImages } from '../composables/images';
import { sha7 } from '../composables/model';
import { useEvidenceStore } from '../stores/evidence';

// The screenshot viewer (review Phase 2 plan §3.4, "UI"): the image, "2 of 3 · Refund two orders at once · from
// 3f2a1c0 · 1440 × 900 · 412 KB", ← and → round the step's screenshots, Copy image, and Delete (with a confirmation;
// not on a session that was started over). Esc closes it. Mounted only while a screenshot is shown, so it opens above
// a finding's dialog too: a dialog's portal takes its place in the page when it mounts (hunt 6 F6).
const props = defineProps<{ session: ReviewSession }>();
const { t, locale } = useI18n();
const evidence = useEvidenceStore();
const { urls } = useEvidenceImages();

const shown = computed(() => evidence.shown);
const open = computed({
  get: () => shown.value !== null,
  set: (value: boolean) => {
    if (!value) evidence.view(null);
  },
});
const siblings = computed(() => (shown.value ? evidence.forStep(shown.value.stepId) : []));
// Why Previous and Next are off (UI clarity, pass 2): their tooltip says so.
const stepWhy = computed(() => (siblings.value.length < 2 ? t('review.why.oneScreenshot') : undefined));
const index = computed(() => siblings.value.findIndex((e) => e.id === shown.value?.id));
const readOnly = computed(() => props.session.state === 'superseded');
const stepTitle = computed(
  () =>
    props.session.steps.find((step) => step.id === shown.value?.stepId)?.title ?? shown.value?.stepId ?? '',
);
const caption = computed(() => {
  const item = shown.value;
  if (!item) return '';
  return [
    t('review.evidence.position', { n: index.value + 1, total: siblings.value.length }),
    stepTitle.value,
    ...(item.sha === props.session.testedSha
      ? []
      : [t('review.evidence.fromCommit', { sha: sha7(item.sha) })]),
    t('review.evidence.dimensions', { width: item.width, height: item.height }),
    sizeText(item.bytes, t, locale.value),
  ].join(' · ');
});

function onKeydown(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  evidence.step(event.key === 'ArrowLeft' ? -1 : 1);
}
</script>

<template>
  <CommonDialog v-if="shown" v-model:open="open">
    <CommonDialogContent
      :show-close-button="false"
      class="flex max-h-[90vh] flex-col sm:max-w-4xl"
      data-testid="review.evidence.viewer"
      @keydown="onKeydown"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.evidence.viewerTitle') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="review.evidence.caption">{{ caption }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div
        class="bg-surface-2 flex min-h-0 flex-1 items-center justify-center rounded-[var(--suite-radius-card)]"
      >
        <img
          v-if="shown && urls.get(shown.id)"
          :src="urls.get(shown.id)"
          :alt="stepTitle"
          class="max-h-[65vh] max-w-full object-contain"
          data-testid="review.evidence.image"
        />
      </div>
      <CommonDialogFooter class="items-center gap-2 sm:justify-between">
        <div class="flex gap-1">
          <CommonButton
            variant="outline"
            size="icon-sm"
            :disabled-reason="stepWhy"
            :aria-label="t('review.evidence.prev')"
            :title="stepWhy ? undefined : t('review.evidence.prev')"
            data-testid="review.evidence.prev"
            @click="evidence.step(-1)"
          >
            <ChevronLeft class="size-4" aria-hidden="true" />
          </CommonButton>
          <CommonButton
            variant="outline"
            size="icon-sm"
            :disabled-reason="stepWhy"
            :aria-label="t('review.evidence.next')"
            :title="stepWhy ? undefined : t('review.evidence.next')"
            data-testid="review.evidence.next"
            @click="evidence.step(1)"
          >
            <ChevronRight class="size-4" aria-hidden="true" />
          </CommonButton>
        </div>
        <div class="flex gap-2">
          <CommonButton
            v-if="shown && !readOnly"
            variant="outline"
            data-testid="review.evidence.remove"
            @click="evidence.remove(shown)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
            {{ t('review.evidence.remove') }}
          </CommonButton>
          <CommonButton
            v-if="shown"
            variant="outline"
            data-testid="review.evidence.copy"
            @click="evidence.copy(shown)"
          >
            <ClipboardCopy class="size-3.5" aria-hidden="true" />
            {{ t('review.evidence.copy') }}
          </CommonButton>
          <CommonButton data-testid="review.evidence.close" @click="open = false">{{
            t('review.evidence.close')
          }}</CommonButton>
        </div>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
