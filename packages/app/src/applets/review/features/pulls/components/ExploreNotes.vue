<script setup lang="ts">
import { NOTE_KINDS, NOTE_TEXT_MAX, NoteTextSchema, type NoteKind, type ReviewNote } from '@suite/contracts';
import { Pencil, Plus, Trash2 } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonInput,
  CommonSegmented,
} from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { clockText } from '../composables/explore';
import { textWhy } from '../composables/why';
import { useExploreStore } from '../stores/explore';

// An exploratory session's notes (review Phase 3 plan §3.2.1, PR 11; UI design pass v2, board AirExplore): one line to
// add a note (its text, its kind as a segmented control, Add; ↵ or ⌘↵ adds it, N in the panel comes here, 1–4 pick the
// kind), then the notes as a timeline: each with its time on the session's timer as a mono chip, its kind as a badge
// (a finding red, a question blue, an idea amber, a note grey), its text, and Delete. 1–4 on a note's row change its
// kind. What the tester typed is shown as text only.
defineProps<{ readOnly: boolean }>();
const { t } = useI18n();
const explore = useExploreStore();

const kind = shallowRef<NoteKind>('note');
const text = shallowRef('');
const saving = shallowRef(false);
const textEl = useTemplateRef<InstanceType<typeof CommonInput>>('textEl');
const valid = computed(() => NoteTextSchema.safeParse(text.value).success);
// Why Add note is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const saveWhy = computed(() =>
  valid.value ? (saving.value ? t('review.why.saving') : undefined) : textWhy(t, text.value, NOTE_TEXT_MAX),
);

async function compose(): Promise<void> {
  await nextTick();
  (textEl.value?.$el as HTMLInputElement | undefined)?.focus();
}

async function save(): Promise<void> {
  if (!valid.value || saving.value) return;
  saving.value = true;
  try {
    if (await explore.addNote(kind.value, text.value.trim())) {
      text.value = '';
      kind.value = 'note';
    }
  } finally {
    saving.value = false;
  }
}

function onTextKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    void save();
  } else if (event.key === 'Escape' && text.value !== '') {
    event.preventDefault();
    event.stopPropagation();
    text.value = '';
  }
}

/** 1–4: the kind, in NOTE_KINDS' order; null for any other key. */
function kindKey(event: KeyboardEvent): NoteKind | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const index = Number(event.key) - 1;
  return Number.isInteger(index) && index >= 0 && index < NOTE_KINDS.length
    ? (NOTE_KINDS[index] ?? null)
    : null;
}

function onKindKeydown(event: KeyboardEvent): void {
  const chosen = kindKey(event);
  if (chosen === null) return;
  event.preventDefault();
  kind.value = chosen;
}

function onNoteKeydown(event: KeyboardEvent, note: ReviewNote): void {
  const chosen = kindKey(event);
  if (chosen === null || event.target !== event.currentTarget) return;
  event.preventDefault();
  void explore.setKind(note, chosen);
}

const at = (note: ReviewNote): string => clockText(note.elapsedMs);
/** Each kind's badge tone. */
const TONE = { bug: 'danger', question: 'info', idea: 'warning', note: 'neutral' } as const;
const kinds = computed(() =>
  NOTE_KINDS.map((each) => ({ value: each, label: t(`review.explore.kind.${each}`) })),
);
function chooseKind(value: string): void {
  const chosen = NOTE_KINDS.find((each) => each === value);
  if (chosen) kind.value = chosen;
}

defineExpose({ compose });
</script>

<template>
  <div class="grid gap-4">
    <div v-if="!readOnly" class="flex flex-wrap items-center gap-2">
      <div
        class="bg-background focus-within:ring-ring flex h-[42px] min-w-56 flex-1 items-center gap-2 rounded-[12px] px-3.5 shadow-[0_0_0_1px_var(--border)] focus-within:ring-2 dark:bg-card"
      >
        <Pencil class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
        <label for="review-note-text" class="sr-only">{{ t('review.explore.note.textLabel') }}</label>
        <CommonInput
          id="review-note-text"
          ref="textEl"
          v-model="text"
          :maxlength="NOTE_TEXT_MAX"
          class="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
          :placeholder="t('review.explore.note.placeholder')"
          data-testid="review.explore.note.text"
          @keydown="onTextKeydown"
        />
      </div>
      <CommonSegmented
        :model-value="kind"
        :options="kinds"
        :aria-label="t('review.explore.note.kindLabel')"
        data-testid="review.explore.note.kind"
        @update:model-value="chooseKind"
        @keydown="onKindKeydown"
      />
      <CommonButton :disabled-reason="saveWhy" data-testid="review.explore.note.save" @click="save">
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('review.explore.note.save') }}
      </CommonButton>
    </div>
    <CommonCard v-if="explore.notes.length > 0" class="gap-0 px-4 py-4">
      <h3 class="sr-only">{{ t('review.explore.notes', { n: explore.notes.length }) }}</h3>
      <ul class="grid" data-testid="review.explore.notes">
        <li
          v-for="(note, index) in explore.notes"
          :key="note.id"
          tabindex="0"
          class="group focus-visible:ring-ring grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-4 rounded-[10px] outline-none focus-visible:ring-2"
          :aria-label="
            t('review.explore.note.rowLabel', { kind: t(`review.explore.kind.${note.kind}`), at: at(note) })
          "
          :data-testid="`review.explore.note.${note.id}`"
          :data-kind="note.kind"
          @keydown="(event: KeyboardEvent) => onNoteKeydown(event, note)"
        >
          <div class="flex flex-col items-center">
            <CommonChip mono class="mt-1">{{ at(note) }}</CommonChip>
            <span
              v-if="index < explore.notes.length - 1"
              class="bg-line my-1 w-px flex-1"
              aria-hidden="true"
            />
          </div>
          <div class="grid min-w-0 justify-items-start gap-1.5 pb-4">
            <CommonBadge :tone="TONE[note.kind]">{{ t(`review.explore.kind.${note.kind}`) }}</CommonBadge>
            <p class="text-text text-sm break-words whitespace-pre-wrap">{{ note.text }}</p>
          </div>
          <CommonButton
            v-if="!readOnly"
            variant="ghost"
            size="icon-sm"
            class="text-text-3 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
            :aria-label="t('review.explore.note.remove')"
            :title="t('review.explore.note.remove')"
            :data-testid="`review.explore.note.${note.id}.remove`"
            @click="explore.removeNote(note)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </li>
      </ul>
    </CommonCard>
  </div>
</template>
