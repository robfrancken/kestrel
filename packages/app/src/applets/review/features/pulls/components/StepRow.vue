<script setup lang="ts">
import {
  NOTE_MAX,
  STEP_RESULTS,
  type ReviewCaptureSummary,
  type ReviewEvidence,
  type ReviewStep,
  type StepResult,
} from '@suite/contracts';
import { Ban, Bug, Check, ChevronRight, Circle, MessageSquarePlus, Minus, X } from '@lucide/vue';
import {
  CommonButton,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonTextarea,
} from '@suite/ui-kit';
import { useDebounceFn } from '@vueuse/core';
import { computed, nextTick, shallowRef, useTemplateRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { chordFromEvent } from '#app/services/keybindings';
import { useShellInternal } from '#app/shell/use-shell';
import { filesOf } from '../composables/evidence';
import { stepKey, stepMark } from '../composables/model';
import AddScreenshot from './AddScreenshot.vue';
import CaptureBadges from './CaptureBadges.vue';
import EvidenceStrip from './EvidenceStrip.vue';

// One checklist step (review design §4.1): its title, its detail (expandable), Pass / Fail / Blocked / N/A as a radio
// group labelled by the step, and a note that opens on Fail or Blocked or on click. While the row (not its note) has
// the focus: ↑/↓ move, P, F, B and N record a result, ↵ edits the note; Esc in the note comes back to the row.
// Review Phase 2 plan §3.4: the step's screenshots under it; an image pasted while the row (not its note) has the
// focus, or dropped on the row, is added to the step. §3.1 (PR 9): after Update, a pill says the result was carried
// from an older commit, or that the step waits to be tested again, with what it was. Phase 3 plan §3.1.1 (PR 10): the
// step's captures from the review window, under its screenshots. WP 14.14b: File a finding… from the step.
const props = defineProps<{
  step: ReviewStep;
  readOnly: boolean;
  evidence: readonly ReviewEvidence[];
  captures: readonly ReviewCaptureSummary[];
  testedSha: string;
  /** Phase 3 plan §3.2.3: product mode's plain words for the results, with the detail open. */
  plain?: boolean;
}>();
const emit = defineEmits<{
  result: [result: StepResult];
  note: [note: string];
  move: [by: 1 | -1];
  evidence: [files: File[]];
  view: [evidence: ReviewEvidence];
  capture: [capture: ReviewCaptureSummary];
  finding: [];
}>();
const { t } = useI18n();
const shell = useShellInternal();

const NOTE_SAVE_MS = 500;
const FINISH = 'review.finish';
const ICONS: Record<StepResult | 'none', { icon: Component; class: string }> = {
  pass: { icon: Check, class: 'text-success' },
  fail: { icon: X, class: 'text-danger' },
  blocked: { icon: Ban, class: 'text-warning' },
  na: { icon: Minus, class: 'text-text-3' },
  none: { icon: Circle, class: 'text-text-3' },
};

const root = useTemplateRef<HTMLElement>('root');
const noteEl = useTemplateRef<InstanceType<typeof CommonTextarea>>('noteEl');
const expanded = shallowRef(props.plain === true);
const noteOpen = shallowRef(false);
const noteFocused = shallowRef(false);
const note = shallowRef(props.step.note);
watch(
  () => props.step.note,
  (saved) => {
    if (!noteFocused.value) note.value = saved;
  },
);
const showNote = computed(
  () =>
    noteOpen.value || note.value !== '' || props.step.result === 'fail' || props.step.result === 'blocked',
);
const status = computed(() => ICONS[props.step.result ?? 'none']);
const mark = computed(() => stepMark(props.step));
const ids = computed(() => `review-step-${props.step.id}`);

const saveNote = useDebounceFn(() => emit('note', note.value), NOTE_SAVE_MS);
function onNoteBlur(): void {
  noteFocused.value = false;
  if (note.value !== props.step.note) emit('note', note.value);
}

function choose(value: unknown): void {
  if (typeof value === 'string' && (STEP_RESULTS as readonly string[]).includes(value))
    emit('result', value as StepResult);
}

/** Focuses the row: its chosen result, else its first one. */
function focus(): void {
  const radios = root.value?.querySelectorAll<HTMLElement>('[role="radio"]');
  const checked = root.value?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
  (checked ?? radios?.[0])?.focus();
}

async function editNote(): Promise<void> {
  noteOpen.value = true;
  await nextTick();
  (noteEl.value?.$el as HTMLTextAreaElement | undefined)?.focus();
}

/**
 * A radio prevents Enter (WAI-ARIA), Mod+Enter included, so the app's keyboard dispatch skips it: the chord bound to
 * Finish… runs from the row instead.
 */
function finishFromRadio(event: KeyboardEvent): boolean {
  if (!event.defaultPrevented || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return false;
  if (!shell.keymap.value.commandsFor(chordFromEvent(event)).includes(FINISH)) return false;
  void shell.commands.execute(FINISH).catch(() => undefined);
  return true;
}

/** A button in the row other than a result's radio: ↵ presses it rather than editing the note. */
const isButton = (target: HTMLElement | null): boolean =>
  target?.tagName === 'BUTTON' && target.getAttribute('role') !== 'radio';

function onKeydown(event: KeyboardEvent): void {
  if (finishFromRadio(event)) return;
  if ((event.target as HTMLElement | null)?.tagName === 'TEXTAREA') {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      focus();
    }
    return;
  }
  const action = stepKey(event);
  if (action === null || (props.readOnly && action.kind !== 'move')) return;
  if (action.kind === 'note' && isButton(event.target as HTMLElement | null)) return;
  event.preventDefault();
  if (action.kind === 'result') emit('result', action.result);
  else if (action.kind === 'move') emit('move', action.by);
  else void editNote();
}

/** An image pasted on the row; a paste into the note, or of text, is left to the browser. */
function onPaste(event: ClipboardEvent): void {
  if (props.readOnly || (event.target as HTMLElement | null)?.closest('textarea, input')) return;
  const files = filesOf(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  emit('evidence', files);
}

const dropping = shallowRef(false);
const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;
function onDragOver(event: DragEvent): void {
  if (props.readOnly || !carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  dropping.value = true;
}
function onDrop(event: DragEvent): void {
  dropping.value = false;
  if (props.readOnly) return;
  const files = filesOf(event.dataTransfer);
  if (files.length === 0) return;
  event.preventDefault();
  emit('evidence', files);
}

defineExpose({ focus });
</script>

<template>
  <li
    ref="root"
    class="group border-line grid gap-1.5 border-b py-2 last:border-b-0"
    :class="dropping ? 'bg-accent-soft' : ''"
    :data-testid="`review.step.${step.id}`"
    :data-result="step.result ?? 'none'"
    @keydown="onKeydown"
    @paste="onPaste"
    @dragover="onDragOver"
    @dragleave="dropping = false"
    @drop="onDrop"
  >
    <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      <div class="flex min-w-0 flex-1 basis-64 items-start gap-2">
        <component
          :is="status.icon"
          class="mt-0.5 size-3.5 shrink-0"
          :class="status.class"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <p :id="`${ids}-title`" class="text-text text-sm">{{ step.title }}</p>
          <p v-if="step.addedByTester" class="text-text-3 text-xs">{{ t('review.step.addedByTester') }}</p>
          <div v-if="mark" class="mt-0.5 flex flex-wrap items-center gap-1.5">
            <StatusPill
              v-if="mark.kind === 'retest'"
              tone="warning"
              :label="t('review.step.retest')"
              :data-testid="`review.step.${step.id}.retest`"
            />
            <StatusPill
              v-else
              tone="neutral"
              :label="t('review.step.carried', { sha: mark.sha })"
              :data-testid="`review.step.${step.id}.carried`"
            />
            <span
              v-if="mark.kind === 'retest' && mark.was"
              class="text-text-3 text-xs"
              :data-testid="`review.step.${step.id}.previous`"
              >{{
                mark.was.note === ''
                  ? t('review.step.previous', {
                      result: t(`review.result.${mark.was.result}`),
                      sha: mark.was.sha,
                    })
                  : t('review.step.previousNote', {
                      result: t(`review.result.${mark.was.result}`),
                      sha: mark.was.sha,
                      note: mark.was.note,
                    })
              }}</span
            >
          </div>
        </div>
        <CommonButton
          v-if="step.detail"
          variant="ghost"
          size="icon-xs"
          class="text-text-3 shrink-0"
          :aria-expanded="expanded"
          :aria-controls="`${ids}-detail`"
          :aria-label="t('review.step.detailOf', { title: step.title })"
          :title="t('review.step.detailOf', { title: step.title })"
          :data-testid="`review.step.${step.id}.detailToggle`"
          @click="expanded = !expanded"
        >
          <ChevronRight
            class="size-3.5 transition-transform"
            :class="expanded ? 'rotate-90' : ''"
            aria-hidden="true"
          />
        </CommonButton>
      </div>
      <CommonRadioGroup
        orientation="horizontal"
        class="flex shrink-0 items-center gap-3"
        :model-value="step.result ?? ''"
        :disabled="readOnly"
        :title="readOnly ? t('review.why.superseded') : undefined"
        :aria-labelledby="`${ids}-title`"
        :data-testid="`review.step.${step.id}.results`"
        @update:model-value="choose"
      >
        <div v-for="result in STEP_RESULTS" :key="result" class="flex items-center gap-1">
          <CommonRadioGroupItem
            :id="`${ids}-${result}`"
            :value="result"
            :data-testid="`review.step.${step.id}.${result}`"
          />
          <CommonLabel :for="`${ids}-${result}`" class="text-text-2 text-xs font-normal">{{
            t(plain ? `review.result.plain.${result}` : `review.result.${result}`)
          }}</CommonLabel>
        </div>
      </CommonRadioGroup>
      <CommonButton
        v-if="!readOnly"
        variant="ghost"
        size="icon-xs"
        class="text-text-3 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
        :class="showNote ? 'invisible' : ''"
        :aria-label="t('review.step.addNoteTo', { title: step.title })"
        :title="t('review.step.addNoteTo', { title: step.title })"
        :data-testid="`review.step.${step.id}.addNote`"
        @click="editNote"
      >
        <MessageSquarePlus class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <AddScreenshot
        v-if="!readOnly"
        :step-id="step.id"
        :title="step.title"
        class="text-text-3 shrink-0 focus-visible:opacity-100"
        :class="evidence.length > 0 ? '' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'"
        @add="(files) => emit('evidence', files)"
      />
      <CommonButton
        v-if="!readOnly"
        variant="ghost"
        size="icon-xs"
        class="text-text-3 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
        :aria-label="t('review.step.fileFinding', { title: step.title })"
        :title="t('review.step.fileFinding', { title: step.title })"
        :data-testid="`review.step.${step.id}.finding`"
        @click="emit('finding')"
      >
        <Bug class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <p
      v-if="step.detail && expanded"
      :id="`${ids}-detail`"
      class="text-text-2 pl-5.5 text-xs whitespace-pre-wrap"
      :data-testid="`review.step.${step.id}.detail`"
    >
      {{ step.detail }}
    </p>
    <div v-if="showNote" class="pl-5.5">
      <label :for="`${ids}-note`" class="sr-only">{{
        t('review.step.noteLabel', { title: step.title })
      }}</label>
      <CommonTextarea
        :id="`${ids}-note`"
        ref="noteEl"
        v-model="note"
        rows="2"
        :maxlength="NOTE_MAX"
        :readonly="readOnly"
        class="min-h-0 text-xs"
        :placeholder="t('review.step.notePlaceholder')"
        :data-testid="`review.step.${step.id}.note`"
        @input="saveNote"
        @focus="noteFocused = true"
        @blur="onNoteBlur"
      />
    </div>
    <EvidenceStrip
      :step-id="step.id"
      :title="step.title"
      :evidence="evidence"
      :tested-sha="testedSha"
      @open="(item) => emit('view', item)"
    />
    <CaptureBadges
      :step-id="step.id"
      :title="step.title"
      :captures="captures"
      @open="(capture) => emit('capture', capture)"
    />
  </li>
</template>
