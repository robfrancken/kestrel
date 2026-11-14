<script setup lang="ts">
import { REVIEW_LIMITS, StepTitleSchema, type ReviewSession } from '@suite/contracts';
import { Plus, Sparkles } from '@lucide/vue';
import { CommonButton, CommonCard, CommonInput } from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { provideEvidenceImages } from '../composables/images';
import { textWhy } from '../composables/why';
import { useEvidenceStore } from '../stores/evidence';
import { useFindingsStore } from '../stores/findings';
import { useSessionStore } from '../stores/session';
import { useSuggestStore } from '../stores/suggest';
import { useReviewWindowStore } from '../stores/window';
import CaptureViewer from './CaptureViewer.vue';
import EvidenceViewer from './EvidenceViewer.vue';
import StepRow from './StepRow.vue';
import SuggestDialog from './SuggestDialog.vue';

// The session's checklist (review design §4.1) in a card: headed by its name, a row per step, and + Add a step. UI
// design pass (board AirSession): the first step without a result is the next one, whose row shows Pass and Fail. Each
// row shows its step's screenshots (Phase 2 plan §3.4), from blob URLs this section makes and revokes, and opens the
// viewer.
// The pull request's own checkboxes (§3.6) come under their own heading. Phase 3 plan §3.1.1 (PR 10): each row's
// captures open the capture viewer, and the row that last had the focus is the one the review window captures for.
// WP 14.14b: a row focused for the first time starts its step's database snapshot, and File a finding… files from it.
// Phase 3 plan §3.2.4: while AI is on, Suggest steps… beside + Add a step shows what would be sent, then the answer.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const ht = useHostText();
const sessions = useSessionStore();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();
const findings = useFindingsStore();
const suggest = useSuggestStore();
provideEvidenceImages(
  () => evidence.items,
  (item) => evidence.read(item),
);

const readOnly = computed(() => props.session.state === 'superseded');
const firstFromPull = computed(() => props.session.steps.findIndex((step) => step.fromPullRequest));
/** The next step to test: the first without a result. */
const next = computed(() =>
  readOnly.value ? null : (props.session.steps.find((step) => step.result === null)?.id ?? null),
);

// By step id: a v-for's ref array isn't kept in the list's order.
const rows = new Map<string, InstanceType<typeof StepRow>>();
function setRow(id: string, row: unknown): void {
  if (row) rows.set(id, row as InstanceType<typeof StepRow>);
  else rows.delete(id);
}
function move(index: number, by: 1 | -1): void {
  const next = props.session.steps[Math.min(props.session.steps.length - 1, Math.max(0, index + by))];
  if (next) rows.get(next.id)?.focus();
}

/** A row has the focus: the review window captures for it, and its database snapshot starts the first time. */
function focused(stepId: string): void {
  windows.focusedStep = stepId;
  void findings.stepFocused(stepId);
}

/** ⇧⌘S (Ctrl+Shift+S) on a step's row, while the review window is open: a capture for that step, as in the window. */
function captureKey(event: KeyboardEvent, stepId: string): void {
  if (windows.browser === null || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return;
  if (!(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  event.stopPropagation();
  windows.focusedStep = stepId;
  void windows.capture();
}

const adding = shallowRef(false);
const newTitle = shallowRef('');
const input = useTemplateRef<InstanceType<typeof CommonInput>>('input');
const titleValid = computed(() => StepTitleSchema.safeParse(newTitle.value).success);
// Why Add is off (UI clarity, pass 2): its tooltip says so.
const addWhy = computed(() =>
  titleValid.value ? undefined : textWhy(t, newTitle.value, REVIEW_LIMITS.stepTitle),
);

async function startAdding(): Promise<void> {
  adding.value = true;
  newTitle.value = '';
  await nextTick();
  (input.value?.$el as HTMLInputElement | undefined)?.focus();
}

async function add(): Promise<void> {
  if (!titleValid.value) return;
  await sessions.addStep(newTitle.value.trim());
  newTitle.value = '';
}

function onAddKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') void add();
  else if (event.key === 'Escape') adding.value = false;
  else return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <CommonCard class="gap-0 px-2 py-2">
    <section aria-labelledby="review-checklist-name" data-testid="review.checklist">
      <h2
        id="review-checklist-name"
        class="text-text-3 px-3 pt-1.5 pb-1 text-xs font-medium"
        data-testid="review.session.checklistName"
      >
        {{ session.checklist.name }}
      </h2>
      <ul class="grid gap-0.5" data-testid="review.checklist.steps">
        <template v-for="(step, index) in session.steps" :key="step.id">
          <li
            v-if="index === firstFromPull"
            class="text-text-3 px-3 pt-4 pb-1 text-xs font-medium"
            data-testid="review.checklist.fromPull"
          >
            <h4>{{ ht('review.checklist.fromPull') }}</h4>
          </li>
          <StepRow
            :ref="(row) => setRow(step.id, row)"
            :step="step"
            :read-only="readOnly"
            :next="step.id === next"
            :evidence="evidence.forStep(step.id)"
            :captures="windows.forStep(step.id)"
            :tested-sha="session.testedSha"
            :plain="session.mode === 'product'"
            @result="(result) => sessions.setStep(step.id, result)"
            @note="(note) => sessions.setNote(step.id, note)"
            @move="(by) => move(index, by)"
            @evidence="(files) => evidence.add(step.id, files)"
            @view="(item) => evidence.view(item)"
            @capture="(capture) => windows.view(capture)"
            @finding="findings.fileFrom(step.id)"
            @focusin="focused(step.id)"
            @keydown="(event: KeyboardEvent) => captureKey(event, step.id)"
          />
        </template>
      </ul>
      <EvidenceViewer :session="session" />
      <CaptureViewer :session="session" />
      <div v-if="!readOnly" class="flex items-center gap-2 px-1 pt-1.5 pb-0.5">
        <template v-if="adding">
          <label for="review-new-step" class="sr-only">{{ t('review.step.newLabel') }}</label>
          <CommonInput
            id="review-new-step"
            ref="input"
            v-model="newTitle"
            class="h-7 flex-1 text-sm"
            :placeholder="t('review.step.newPlaceholder')"
            data-testid="review.step.newTitle"
            @keydown="onAddKeydown"
          />
          <CommonButton
            size="xs"
            :disabled="!titleValid"
            :disabled-reason="addWhy"
            data-testid="review.step.addConfirm"
            @click="add"
            >{{ t('review.step.addConfirm') }}</CommonButton
          >
          <CommonButton
            variant="ghost"
            size="xs"
            data-testid="review.step.addCancel"
            @click="adding = false"
            >{{ t('review.step.addCancel') }}</CommonButton
          >
        </template>
        <CommonButton
          v-else
          variant="ghost"
          size="xs"
          class="text-text-2"
          data-testid="review.step.add"
          @click="startAdding"
        >
          <Plus class="size-3.5" aria-hidden="true" />
          {{ t('review.step.add') }}
        </CommonButton>
        <CommonButton
          v-if="!adding && suggest.available"
          variant="ghost"
          size="xs"
          class="text-text-2"
          data-testid="review.suggest.open"
          @click="suggest.ask()"
        >
          <Sparkles class="size-3.5" aria-hidden="true" />
          {{ t('review.suggest.open') }}
        </CommonButton>
      </div>
      <SuggestDialog />
    </section>
  </CommonCard>
</template>
