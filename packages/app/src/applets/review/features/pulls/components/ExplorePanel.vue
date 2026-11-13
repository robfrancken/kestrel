<script setup lang="ts">
import { EXPLORE_STEP_ID, type ReviewSession } from '@suite/contracts';
import { Flag } from '@lucide/vue';
import { CommonCard, CommonIconTile } from '@suite/ui-kit';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useExploreTimer } from '../composables/explore-timer';
import { provideEvidenceImages } from '../composables/images';
import { useEvidenceStore } from '../stores/evidence';
import { useReviewWindowStore } from '../stores/window';
import AddScreenshot from './AddScreenshot.vue';
import CaptureBadges from './CaptureBadges.vue';
import CaptureViewer from './CaptureViewer.vue';
import EvidenceStrip from './EvidenceStrip.vue';
import EvidenceViewer from './EvidenceViewer.vue';
import ExploreNotes from './ExploreNotes.vue';
import WrapUpDialog from './WrapUpDialog.vue';

// An exploratory session (review Phase 3 plan §3.2.1, PR 11, REVIEW-19; UI design pass v2, board AirExplore) in place
// of the checklist: the charter as a sky card, "Time's up" at the time box (the timer, kept by the core, is in the page
// header with Wrap up…, which posts one comment after its preview; nothing happens by itself), the notes (N for a new
// one), and the session's screenshots and captures (its one step, `charter`). The charter and the notes are shown as
// text only.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();
provideEvidenceImages(
  () => evidence.items,
  (item) => evidence.read(item),
);

const state = computed(() => props.session.explore);
const readOnly = computed(() => props.session.state === 'superseded');
const { timer } = useExploreTimer(() => props.session);
const notes = useTemplateRef<InstanceType<typeof ExploreNotes>>('notes');
const stepEvidence = computed(() => evidence.forStep(EXPLORE_STEP_ID));

/** N, anywhere in the panel but a field: a new note. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key.toLowerCase() !== 'n' || event.metaKey || event.ctrlKey || event.altKey || readOnly.value)
    return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, [contenteditable="true"], [role="radio"]')) return;
  event.preventDefault();
  void notes.value?.compose();
}
</script>

<template>
  <section
    v-if="state"
    class="grid gap-4"
    :aria-label="t('review.explore.label')"
    tabindex="-1"
    data-testid="review.explore"
    @keydown="onKeydown"
  >
    <div
      class="bg-info-soft flex items-start gap-3 rounded-[14px] px-4 py-3.5 shadow-[0_0_0_1px_color-mix(in_srgb,var(--info)_25%,transparent)]"
      data-testid="review.explore.charterCard"
    >
      <CommonIconTile :size="32" tone="info"><Flag aria-hidden="true" /></CommonIconTile>
      <div class="grid min-w-0 gap-0.5">
        <h3 class="text-text-2 text-xs">{{ t('review.explore.charter') }}</h3>
        <p
          class="text-text text-sm font-medium break-words whitespace-pre-wrap"
          data-testid="review.explore.charterText"
        >
          {{ state.charter }}
        </p>
      </div>
    </div>
    <p
      v-if="timer?.over !== null && timer?.over !== undefined"
      class="text-warning text-xs"
      role="status"
      data-testid="review.explore.timeUp"
    >
      {{ t('review.explore.timeUp') }}
    </p>
    <ExploreNotes ref="notes" :read-only="readOnly" />
    <CommonCard class="gap-2 px-4 py-4">
      <div class="flex items-center gap-2">
        <h3 class="text-text flex-1 text-sm font-semibold">{{ t('review.explore.screenshots') }}</h3>
        <AddScreenshot
          v-if="!readOnly"
          :step-id="EXPLORE_STEP_ID"
          :title="t('review.explore.charter')"
          @add="(files) => evidence.add(EXPLORE_STEP_ID, files)"
        />
      </div>
      <EvidenceStrip
        :step-id="EXPLORE_STEP_ID"
        :title="t('review.explore.charter')"
        :evidence="stepEvidence"
        :tested-sha="session.testedSha"
        @open="(item) => evidence.view(item)"
      />
      <CaptureBadges
        :step-id="EXPLORE_STEP_ID"
        :title="t('review.explore.charter')"
        :captures="windows.forStep(EXPLORE_STEP_ID)"
        @open="(capture) => windows.view(capture)"
      />
    </CommonCard>
    <EvidenceViewer :session="session" />
    <CaptureViewer :session="session" />
    <WrapUpDialog :session="session" />
  </section>
</template>
