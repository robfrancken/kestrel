<script setup lang="ts">
import { EXPLORE_STEP_ID, type ReviewSession } from '@suite/contracts';
import { Pause, Play, Send } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useIntervalFn } from '@vueuse/core';
import { computed, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { timerText } from '../composables/explore';
import { provideEvidenceImages } from '../composables/images';
import { useEvidenceStore } from '../stores/evidence';
import { useExploreStore } from '../stores/explore';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import AddScreenshot from './AddScreenshot.vue';
import CaptureBadges from './CaptureBadges.vue';
import CaptureViewer from './CaptureViewer.vue';
import EvidenceStrip from './EvidenceStrip.vue';
import EvidenceViewer from './EvidenceViewer.vue';
import ExploreNotes from './ExploreNotes.vue';
import WrapUpDialog from './WrapUpDialog.vue';

// An exploratory session (review Phase 3 plan §3.2.1, PR 11, REVIEW-19) in place of the checklist: the charter, the
// timer the core keeps (Start, Pause, Resume; at the time box "Time's up" and it keeps counting, nothing happens by
// itself), the session's screenshots and captures (its one step, `charter`), the notes (N for a new one), and Wrap up…,
// which posts one comment after its preview. The charter and the notes are shown as text only.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const sessions = useSessionStore();
const explore = useExploreStore();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();
provideEvidenceImages(
  () => evidence.items,
  (item) => evidence.read(item),
);

const state = computed(() => props.session.explore);
const readOnly = computed(() => props.session.state === 'superseded');
const now = shallowRef(Date.now());
// Counts on each second while the timer runs: the core's state is the truth, this only shows it.
useIntervalFn(() => {
  if (state.value?.runningSince) now.value = Date.now();
}, 1_000);
const timer = computed(() => (state.value ? timerText(state.value, now.value) : null));
const action = computed(() => {
  const shown = state.value;
  if (!shown) return null;
  if (shown.runningSince !== null) return 'pause';
  return shown.elapsedMs === 0 ? 'start' : 'resume';
});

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
    class="grid gap-3"
    :aria-label="t('review.explore.label')"
    tabindex="-1"
    data-testid="review.explore"
    @keydown="onKeydown"
  >
    <div class="grid gap-1">
      <h3 class="text-text-2 text-xs font-medium">{{ t('review.explore.charter') }}</h3>
      <p class="text-text text-sm break-words whitespace-pre-wrap" data-testid="review.explore.charterText">
        {{ state.charter }}
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-text font-mono text-sm tabular-nums" role="timer" data-testid="review.explore.timer">
        {{ t('review.explore.timerText', { time: timer?.shown ?? '0:00', minutes: state.minutes }) }}
        <span v-if="timer?.over !== null && timer?.over !== undefined" class="text-warning">{{
          t('review.explore.over', { n: timer.over })
        }}</span>
      </span>
      <CommonButton
        v-if="!readOnly && action"
        variant="outline"
        size="xs"
        data-testid="review.explore.timer.toggle"
        @click="explore.timer(action)"
      >
        <Pause v-if="action === 'pause'" class="size-3.5" aria-hidden="true" />
        <Play v-else class="size-3.5" aria-hidden="true" />
        {{ t(`review.explore.${action}`) }}
      </CommonButton>
      <p
        v-if="timer?.over !== null && timer?.over !== undefined"
        class="text-warning w-full text-xs"
        role="status"
        data-testid="review.explore.timeUp"
      >
        {{ t('review.explore.timeUp') }}
      </p>
    </div>
    <div class="grid gap-1.5">
      <div class="flex items-center gap-2">
        <h3 class="text-text-2 flex-1 text-xs font-medium">{{ t('review.explore.screenshots') }}</h3>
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
    </div>
    <ExploreNotes ref="notes" :read-only="readOnly" />
    <div v-if="!readOnly" class="flex justify-end">
      <CommonButton data-testid="review.explore.wrapUp" @click="sessions.wrapUpOpen = true">
        <Send class="size-3.5" aria-hidden="true" />
        {{ t('review.explore.wrapUpOpen') }}
      </CommonButton>
    </div>
    <EvidenceViewer :session="session" />
    <CaptureViewer :session="session" />
    <WrapUpDialog :session="session" />
  </section>
</template>
