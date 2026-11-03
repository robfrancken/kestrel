<script setup lang="ts">
import { NOTE_KINDS, NOTE_TEXT_MAX, NoteTextSchema, type NoteKind, type ReviewNote } from '@suite/contracts';
import { Plus, Trash2 } from '@lucide/vue';
import {
  CommonButton,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { clockText } from '../composables/explore';
import { textWhy } from '../composables/why';
import { useExploreStore } from '../stores/explore';

// An exploratory session's notes (review Phase 3 plan §3.2.1, PR 11): New note (N in the panel), its kind (Bug,
// Question, Idea, Note; 1–4 on a note's row or the kind's group), its text, and the list with each note's time on the
// session's timer and Delete. What the tester typed is shown as text only.
defineProps<{ readOnly: boolean }>();
const { t } = useI18n();
const explore = useExploreStore();

const composing = shallowRef(false);
const kind = shallowRef<NoteKind>('note');
const text = shallowRef('');
const saving = shallowRef(false);
const textEl = useTemplateRef<InstanceType<typeof CommonTextarea>>('textEl');
const valid = computed(() => NoteTextSchema.safeParse(text.value).success);
// Why Add note is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const saveWhy = computed(() =>
  valid.value ? (saving.value ? t('review.why.saving') : undefined) : textWhy(t, text.value, NOTE_TEXT_MAX),
);

async function compose(): Promise<void> {
  composing.value = true;
  await nextTick();
  (textEl.value?.$el as HTMLTextAreaElement | undefined)?.focus();
}

async function save(): Promise<void> {
  if (!valid.value || saving.value) return;
  saving.value = true;
  try {
    if (await explore.addNote(kind.value, text.value.trim())) {
      text.value = '';
      kind.value = 'note';
      composing.value = false;
    }
  } finally {
    saving.value = false;
  }
}

function onTextKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    event.stopPropagation();
    void save();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    composing.value = false;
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

defineExpose({ compose });
</script>

<template>
  <div class="grid gap-2">
    <div class="flex items-center gap-2">
      <h3 class="text-text-2 flex-1 text-xs font-medium">
        {{ t('review.explore.notes', { n: explore.notes.length }) }}
      </h3>
      <CommonButton
        v-if="!readOnly && !composing"
        variant="ghost"
        size="xs"
        data-testid="review.explore.note.add"
        @click="compose"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('review.explore.note.add') }}
      </CommonButton>
    </div>
    <div v-if="composing" class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border p-2">
      <CommonRadioGroup
        v-model="kind"
        orientation="horizontal"
        class="flex flex-wrap gap-3"
        :aria-label="t('review.explore.note.kindLabel')"
        data-testid="review.explore.note.kind"
        @keydown="onKindKeydown"
      >
        <div v-for="(each, index) in NOTE_KINDS" :key="each" class="flex items-center gap-1.5">
          <CommonRadioGroupItem
            :id="`review-note-kind-${each}`"
            :value="each"
            :data-testid="`review.explore.note.kind.${each}`"
          />
          <CommonLabel :for="`review-note-kind-${each}`" class="text-xs font-normal">
            {{ t(`review.explore.kind.${each}`) }} <span class="text-text-3">{{ index + 1 }}</span>
          </CommonLabel>
        </div>
      </CommonRadioGroup>
      <label for="review-note-text" class="sr-only">{{ t('review.explore.note.textLabel') }}</label>
      <CommonTextarea
        id="review-note-text"
        ref="textEl"
        v-model="text"
        rows="3"
        :maxlength="NOTE_TEXT_MAX"
        class="text-sm"
        :placeholder="t('review.explore.note.placeholder')"
        data-testid="review.explore.note.text"
        @keydown="onTextKeydown"
      />
      <div class="flex justify-end gap-2">
        <CommonButton
          variant="ghost"
          size="xs"
          data-testid="review.explore.note.cancel"
          @click="composing = false"
          >{{ t('review.explore.note.cancel') }}</CommonButton
        >
        <CommonButton
          size="xs"
          :disabled="!valid || saving"
          :title="saveWhy"
          data-testid="review.explore.note.save"
          @click="save"
          >{{ t('review.explore.note.save') }}</CommonButton
        >
      </div>
    </div>
    <ul v-if="explore.notes.length > 0" class="grid gap-1" data-testid="review.explore.notes">
      <li
        v-for="note in explore.notes"
        :key="note.id"
        tabindex="0"
        class="border-line focus-visible:ring-ring grid gap-0.5 rounded-[var(--suite-radius-control)] border px-2 py-1.5 outline-none focus-visible:ring-2"
        :aria-label="
          t('review.explore.note.rowLabel', { kind: t(`review.explore.kind.${note.kind}`), at: at(note) })
        "
        :data-testid="`review.explore.note.${note.id}`"
        :data-kind="note.kind"
        @keydown="(event: KeyboardEvent) => onNoteKeydown(event, note)"
      >
        <div class="flex items-center gap-2 text-xs">
          <span class="text-text font-medium">{{ t(`review.explore.kind.${note.kind}`) }}</span>
          <span class="text-text-3 font-mono tabular-nums">{{ at(note) }}</span>
          <span class="flex-1" />
          <CommonButton
            v-if="!readOnly"
            variant="ghost"
            size="icon-sm"
            :aria-label="t('review.explore.note.remove')"
            :title="t('review.explore.note.remove')"
            :data-testid="`review.explore.note.${note.id}.remove`"
            @click="explore.removeNote(note)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </div>
        <p class="text-text text-sm break-words whitespace-pre-wrap">{{ note.text }}</p>
      </li>
    </ul>
  </div>
</template>
