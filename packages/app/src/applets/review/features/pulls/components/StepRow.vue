<script setup lang="ts">
import {
  NOTE_MAX,
  type ReviewCaptureSummary,
  type ReviewEvidence,
  type ReviewStep,
  type StepResult,
} from '@suite/contracts';
import { Ban, Bug, Check, ChevronRight, Ellipsis, MessageSquarePlus, Minus, X } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonTextarea,
} from '@suite/ui-kit';
import { useDebounceFn } from '@vueuse/core';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { filesOf } from '../composables/evidence';
import { stepKey, stepMark } from '../composables/model';
import AddScreenshot from './AddScreenshot.vue';
import CaptureBadges from './CaptureBadges.vue';
import EvidenceStrip from './EvidenceStrip.vue';

// One checklist step (review design §4.1; UI design pass v2, board AirSession): a circle with its result (a check, a
// cross, or empty while it waits; the result in words for screen readers), its title, its detail (expandable), and a
// note that opens on Fail or Blocked or on click, and reads as its first line once written (in red on a failed step).
// The next step to test (`next`) is highlighted in sky blue and shows Fail and Pass, with Blocked and N/A in its ···
// menu; on any other row they show while it has the pointer or the focus. While the row (not its note) has the focus: ↑/↓ move, P,
// F, B and N record a result, ↵ edits the note; Esc in the note comes back to the row.
// Review Phase 2 plan §3.4: the step's screenshots under it; an image pasted while the row (not its note) has the
// focus, or dropped on the row, is added to the step. §3.1 (PR 9): after Update, a line says the result was carried
// from an older commit, or that the step waits to be tested again, with what it was. Phase 3 plan §3.1.1 (PR 10): the
// step's captures from the review window, under its screenshots. WP 14.14b: File a finding… from the step.
const props = defineProps<{
  step: ReviewStep;
  readOnly: boolean;
  /** The next step to test: its Pass and Fail always show. */
  next?: boolean;
  evidence: readonly ReviewEvidence[];
  captures: readonly ReviewCaptureSummary[];
  testedSha: string;
  /** Phase 3 plan §3.2.3: product mode's plain words for the results, with the detail open. */
  plain?: boolean;
}>();
const emit = defineEmits<{
  /** null clears the result: the step is not done again (hunt 6, design call 10). */
  result: [result: StepResult | null];
  note: [note: string];
  move: [by: 1 | -1];
  evidence: [files: File[]];
  view: [evidence: ReviewEvidence];
  capture: [capture: ReviewCaptureSummary];
  finding: [];
}>();
const { t } = useI18n();

const NOTE_SAVE_MS = 500;
/** Each result's circle: its tint and its mark. */
const CIRCLES = {
  pass: { tint: 'bg-success-soft text-success', icon: Check },
  fail: { tint: 'bg-danger-soft text-danger', icon: X },
  blocked: { tint: 'bg-warning-soft text-warning', icon: Ban },
  na: { tint: 'bg-neutral-soft text-text-3', icon: Minus },
} as const;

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
/** The note's editor shows while it is opened or focused, and for a failed or blocked step until it has a note. */
const editing = computed(
  () =>
    noteOpen.value ||
    noteFocused.value ||
    (note.value === '' && (props.step.result === 'fail' || props.step.result === 'blocked')),
);
const firstLine = computed(() => note.value.split('\n', 1)[0] ?? '');
/** A result's label: product mode's plain words, else the testers'. */
const label = (result: StepResult): string =>
  t(props.plain ? `review.result.plain.${result}` : `review.result.${result}`);
const word = computed(() => {
  const result = props.step.result;
  if (result === null) return null;
  return props.plain ? t(`review.result.plain.${result}`) : t(`review.result.done.${result}`);
});
const mark = computed(() => stepMark(props.step));
const ids = computed(() => `review-step-${props.step.id}`);

const saveNote = useDebounceFn(() => emit('note', note.value), NOTE_SAVE_MS);
function onNoteBlur(): void {
  noteFocused.value = false;
  noteOpen.value = false;
  if (note.value !== props.step.note) emit('note', note.value);
}

/** Focuses the row: its pressed result, else Pass. */
function focus(): void {
  const results = root.value?.querySelector('[data-slot="step-results"]');
  (
    results?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
    results?.querySelector<HTMLElement>('[data-step-result="pass"]')
  )?.focus();
}

async function editNote(): Promise<void> {
  noteOpen.value = true;
  await nextTick();
  (noteEl.value?.$el as HTMLTextAreaElement | undefined)?.focus();
}

/** A button in the row other than Pass or Fail (which keep the row's keys): ↵ presses it rather than editing the note. */
const isButton = (target: HTMLElement | null): boolean =>
  target?.tagName === 'BUTTON' && !target.hasAttribute('data-step-result');

function onKeydown(event: KeyboardEvent): void {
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
    class="group relative grid gap-1.5 rounded-[10px] px-3 py-2.5"
    :class="
      dropping
        ? 'bg-accent-soft'
        : next
          ? 'bg-info-soft shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--info)_30%,transparent)]'
          : readOnly
            ? ''
            : 'focus-within:bg-surface-2 hover:bg-surface-2'
    "
    :data-testid="`review.step.${step.id}`"
    :data-result="step.result ?? 'none'"
    :data-next="next ? 'true' : undefined"
    @keydown="onKeydown"
    @paste="onPaste"
    @dragover="onDragOver"
    @dragleave="dropping = false"
    @drop="onDrop"
  >
    <div class="flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      <div class="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <span
          v-if="step.result"
          class="grid size-[22px] shrink-0 place-items-center rounded-full"
          :class="CIRCLES[step.result].tint"
          aria-hidden="true"
          :data-testid="`review.step.${step.id}.circle`"
        >
          <component :is="CIRCLES[step.result].icon" class="size-3" stroke-width="2.25" />
        </span>
        <span
          v-else
          class="size-[22px] shrink-0 rounded-full border-2"
          :class="next ? 'border-info' : 'border-line-strong'"
          aria-hidden="true"
          :data-testid="`review.step.${step.id}.circle`"
        />
        <div class="min-w-0 pt-px">
          <p
            :id="`${ids}-title`"
            class="text-sm"
            :class="next || step.result !== null ? 'text-text' : 'text-text-3'"
          >
            {{ step.title }}
          </p>
          <p
            v-if="step.addedByTester"
            class="text-text-3 text-xs"
            :data-testid="`review.step.${step.id}.added`"
          >
            {{ t(step.suggested ? 'review.step.addedSuggested' : 'review.step.addedByTester') }}
          </p>
          <p
            v-if="mark"
            class="text-text-3 text-xs [&>span+span]:before:mx-1 [&>span+span]:before:content-['·']"
          >
            <span
              v-if="mark.kind === 'retest'"
              class="text-warning"
              :data-testid="`review.step.${step.id}.retest`"
              >{{ t('review.step.retest') }}</span
            >
            <span v-else :data-testid="`review.step.${step.id}.carried`">{{
              t('review.step.carried', { sha: mark.sha })
            }}</span>
            <template v-if="mark.kind === 'retest' && mark.was">
              <span :data-testid="`review.step.${step.id}.previous`">{{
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
              }}</span>
            </template>
          </p>
          <button
            v-if="!editing && note !== ''"
            type="button"
            class="hover:text-text focus-visible:ring-ring/50 block max-w-full truncate rounded-sm text-left text-xs outline-none focus-visible:ring-3"
            :class="step.result === 'fail' ? 'text-danger' : 'text-text-2'"
            :title="t('review.step.noteLabel', { title: step.title })"
            :data-testid="`review.step.${step.id}.noteText`"
            @click="editNote"
          >
            {{ t('review.step.noteQuote', { note: firstLine }) }}
          </button>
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
            class="size-3.5 transition-transform motion-reduce:transition-none"
            :class="expanded ? 'rotate-90' : ''"
            aria-hidden="true"
          />
        </CommonButton>
      </div>
      <!-- On any row but the next one the actions show over the row's end on hover or focus, so the title keeps its width. -->
      <div
        v-if="!readOnly"
        class="flex items-center gap-1"
        :class="
          next
            ? 'shrink-0'
            : 'bg-surface-2 absolute end-2 top-2 rounded-[8px] ps-2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
        "
      >
        <div
          class="flex shrink-0 items-center"
          :class="next ? 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100' : ''"
        >
          <CommonButton
            variant="ghost"
            size="icon-xs"
            class="text-text-3 focus-visible:opacity-100"
            :class="editing || note !== '' ? 'invisible' : ''"
            :aria-label="t('review.step.addNoteTo', { title: step.title })"
            :title="t('review.step.addNoteTo', { title: step.title })"
            :data-testid="`review.step.${step.id}.addNote`"
            @click="editNote"
          >
            <MessageSquarePlus class="size-3.5" aria-hidden="true" />
          </CommonButton>
          <AddScreenshot
            :step-id="step.id"
            :title="step.title"
            class="text-text-3 focus-visible:opacity-100"
            @add="(files) => emit('evidence', files)"
          />
          <CommonButton
            variant="ghost"
            size="icon-xs"
            class="text-text-3 focus-visible:opacity-100"
            :aria-label="t('review.step.fileFinding', { title: step.title })"
            :title="t('review.step.fileFinding', { title: step.title })"
            :data-testid="`review.step.${step.id}.finding`"
            @click="emit('finding')"
          >
            <Bug class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </div>
        <div
          role="group"
          :aria-labelledby="`${ids}-title`"
          class="flex shrink-0 items-center gap-1.5"
          data-slot="step-results"
          :data-testid="`review.step.${step.id}.results`"
        >
          <CommonButton
            v-for="result in ['fail', 'pass'] as const"
            :key="result"
            :variant="next && result === 'pass' ? 'default' : 'outline'"
            :size="next ? 'sm' : 'xs'"
            :aria-pressed="step.result === result"
            :data-step-result="result"
            :data-testid="`review.step.${step.id}.${result}`"
            @click="emit('result', result)"
          >
            <component :is="result === 'pass' ? Check : X" aria-hidden="true" />
            {{ label(result) }}
          </CommonButton>
          <CommonDropdownMenu>
            <CommonDropdownMenuTrigger as-child>
              <CommonButton
                variant="ghost"
                size="icon-xs"
                class="text-text-3"
                :aria-label="t('review.step.more', { title: step.title })"
                :title="t('review.step.more', { title: step.title })"
                :data-testid="`review.step.${step.id}.more`"
              >
                <Ellipsis class="size-3.5" aria-hidden="true" />
              </CommonButton>
            </CommonDropdownMenuTrigger>
            <CommonDropdownMenuContent align="end">
              <CommonDropdownMenuItem
                v-for="result in ['blocked', 'na'] as const"
                :key="result"
                :data-testid="`review.step.${step.id}.${result}`"
                @select="emit('result', result)"
                >{{ label(result) }}</CommonDropdownMenuItem
              >
              <CommonDropdownMenuItem
                v-if="step.result !== null"
                :data-testid="`review.step.${step.id}.clear`"
                @select="emit('result', null)"
                >{{ t('review.step.clear') }}</CommonDropdownMenuItem
              >
            </CommonDropdownMenuContent>
          </CommonDropdownMenu>
        </div>
      </div>
      <span v-if="word" class="sr-only" :data-testid="`review.step.${step.id}.word`">{{ word }}</span>
    </div>
    <p
      v-if="step.detail && expanded"
      :id="`${ids}-detail`"
      class="text-text-2 ps-[34px] text-xs whitespace-pre-wrap"
      :data-testid="`review.step.${step.id}.detail`"
    >
      {{ step.detail }}
    </p>
    <div v-if="editing" class="ps-[34px]">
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
