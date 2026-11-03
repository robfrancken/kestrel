<script setup lang="ts">
import { REVIEW_LIMITS, StepTitleSchema, stepCounts, type ChecklistChoice, type ReviewSession } from '@suite/contracts';
import { Plus } from '@lucide/vue';
import { CommonButton, CommonInput, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useHostText } from '../composables/nouns';
import { provideEvidenceImages } from '../composables/images';
import { checklistChoiceOf } from '../composables/model';
import { textWhy } from '../composables/why';
import { useEvidenceStore } from '../stores/evidence';
import { useFindingsStore } from '../stores/findings';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import CaptureViewer from './CaptureViewer.vue';
import ChecklistPicker from './ChecklistPicker.vue';
import EvidenceViewer from './EvidenceViewer.vue';
import StepRow from './StepRow.vue';

// The session's checklist (review design §4.1): the checklist picker, the OS (filled in) and the browser (remembered),
// the progress, a row per step, and + Add a step. Choosing another checklist starts the session over with it. Each row
// shows its step's screenshots (Phase 2 plan §3.4), from blob URLs this section makes and revokes, and opens the viewer.
// The pull request's own checkboxes (§3.6) come under their own heading. Phase 3 plan §3.1.1 (PR 10): each row's
// captures open the capture viewer, and the row that last had the focus is the one the review window captures for.
// WP 14.14b: a row focused for the first time starts its step's database snapshot, and File a finding… files from it.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const ht = useHostText();
const shell = useShell();
const sessions = useSessionStore();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();
const findings = useFindingsStore();
provideEvidenceImages(
  () => evidence.items,
  (item) => evidence.read(item),
);

/** Browsers people test in; the choice is posted with the results. */
const BROWSERS = ['Chrome', 'Safari', 'Firefox', 'Edge', 'Arc', 'Brave', 'Opera'];

const readOnly = computed(() => props.session.state === 'superseded');
const firstFromPull = computed(() => props.session.steps.findIndex((step) => step.fromPullRequest));
const counts = computed(() => stepCounts(props.session.steps));
const answered = computed(() => props.session.steps.filter((step) => step.result !== null).length);
const browsers = computed(() => {
  const current = props.session.environment.browser;
  return current === null || BROWSERS.includes(current) ? BROWSERS : [current, ...BROWSERS];
});

const browser = computed({
  get: () => props.session.environment.browser ?? '',
  set: (value: unknown) => void sessions.setBrowser(typeof value === 'string' && value !== '' ? value : null),
});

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

async function choose(choice: ChecklistChoice): Promise<void> {
  const current = checklistChoiceOf(props.session);
  if (JSON.stringify(current) === JSON.stringify(choice)) return;
  const confirmed = await shell.dialogs.confirm({
    title: t('review.checklist.switchTitle'),
    message: ht('review.checklist.switchMessage'),
    confirmLabel: t('review.checklist.switchConfirm'),
  });
  if (confirmed) await sessions.startOver(choice);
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
  <section class="grid gap-2" :aria-label="t('review.checklist.label')" data-testid="review.checklist">
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('review.checklist.heading') }}</h3>
      <ChecklistPicker :label="session.checklist.name" :disabled="readOnly" @choose="choose" />
      <span class="flex-1" />
      <span class="text-text-3 text-xs" data-testid="review.checklist.os">{{ session.environment.os }}</span>
      <label for="review-browser" class="sr-only">{{ t('review.checklist.browserLabel') }}</label>
      <CommonNativeSelect
        id="review-browser"
        v-model="browser"
        class="w-32 text-xs"
        :disabled="readOnly"
        :title="readOnly ? t('review.why.superseded') : undefined"
        data-testid="review.checklist.browser"
      >
        <CommonNativeSelectOption value="">{{ t('review.checklist.browserNone') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="name in browsers" :key="name" :value="name">{{
          name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <span
        class="text-text-2 font-mono text-xs tabular-nums"
        :aria-label="t('review.checklist.progressLabel', { done: answered, total: counts.total })"
        data-testid="review.checklist.progress"
        >{{ t('review.checklist.progress', { done: answered, total: counts.total }) }}</span
      >
    </div>
    <ul class="grid" data-testid="review.checklist.steps">
      <template v-for="(step, index) in session.steps" :key="step.id">
        <li
          v-if="index === firstFromPull"
          class="text-text-2 pt-3 pb-1 text-xs font-medium"
          data-testid="review.checklist.fromPull"
        >
          <h4>{{ ht('review.checklist.fromPull') }}</h4>
        </li>
        <StepRow
          :ref="(row) => setRow(step.id, row)"
          :step="step"
          :read-only="readOnly"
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
    <div v-if="!readOnly" class="flex items-center gap-2">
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
        <CommonButton variant="ghost" size="xs" data-testid="review.step.addCancel" @click="adding = false">{{
          t('review.step.addCancel')
        }}</CommonButton>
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
    </div>
  </section>
</template>
