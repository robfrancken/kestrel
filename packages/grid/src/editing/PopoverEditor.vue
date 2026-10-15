<script setup lang="ts">
import {
  CommonButton,
  CommonPopover,
  CommonPopoverAnchor,
  CommonPopoverContent,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, nextTick, onMounted, ref } from 'vue';

import { detectPlatform, hasMod } from '../selection/keyboard';
import {
  editorName,
  errorText,
  isComposing,
  useFinisher,
  type EditorEmits,
  type EditorProps,
} from './editor';
import { editText, validate } from './validate';

// The popover editor for JSON and long text (WP 1.9 item 6): a CommonTextarea anchored to the cell. Enter adds
// a line; Mod+Enter or Save commits, Escape or Cancel discards. JSON is checked before the commit and kept as the
// raw text the user typed: it is never parsed into numbers and re-serialized. A click outside commits a valid
// value and keeps an invalid one open; focus moving elsewhere, such as a closing menu handing focus back, doesn't.

const props = withDefaults(defineProps<EditorProps>(), { initialText: undefined });
const emit = defineEmits<EditorEmits>();

const platform = detectPlatform();
const start = editText(props.value);
const text = ref(props.initialText ?? start);
const validation = computed(() => validate(props.column, text.value, props.value));
const error = computed(() => (validation.value.ok ? null : errorText(validation.value.error, props.labels)));
const pristine = () => props.initialText === undefined && text.value === start;
const finisher = useFinisher(emit, {
  validation: () => validation.value,
  pristine,
  original: () => props.value,
});

function onKeydown(event: KeyboardEvent): void {
  if (isComposing(event)) {
    event.stopPropagation();
    return;
  }
  if (event.key === 'Enter' && hasMod(event, platform) && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    finisher.commit('none');
  } else if (event.key === 'Escape') {
    event.preventDefault();
    finisher.cancel();
  }
  // The popover lives outside the grid: no key reaches the grid's handler.
  event.stopPropagation();
}

/** A click outside commits a valid value; an invalid one keeps the popover open with its error, not lost. */
function onOutside(): void {
  if (pristine() || validation.value.ok) finisher.commit('blur');
}

onMounted(async () => {
  await nextTick();
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="grid.editor.textarea"]');
  textarea?.focus();
  textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
});
</script>

<template>
  <CommonPopover :open="true">
    <CommonPopoverAnchor as-child>
      <div class="grid-editor-anchor" aria-hidden="true"></div>
    </CommonPopoverAnchor>
    <CommonPopoverContent
      data-testid="grid.editor.popover"
      align="start"
      :side-offset="2"
      class="w-96 p-2"
      @escape-key-down.prevent="finisher.cancel()"
      @pointer-down-outside="onOutside"
      @focus-outside.prevent
      @open-auto-focus.prevent
      @close-auto-focus.prevent
    >
      <CommonTextarea
        v-model="text"
        data-testid="grid.editor.textarea"
        class="h-48 font-mono text-xs"
        :aria-label="editorName(column, labels)"
        :aria-invalid="error ? 'true' : undefined"
        spellcheck="false"
        @keydown="onKeydown"
      />
      <div class="mt-2 flex items-center gap-2">
        <span v-if="error" data-testid="grid.editor.error" role="alert" class="grid-popover-error">{{
          error
        }}</span>
        <CommonButton
          data-testid="grid.editor.cancel"
          variant="outline"
          size="sm"
          class="ml-auto"
          @click="finisher.cancel()"
        >
          {{ labels.cancel }}
        </CommonButton>
        <CommonButton
          data-testid="grid.editor.save"
          size="sm"
          :disabled="!!error"
          @click="finisher.commit('none')"
        >
          {{ labels.save }}
        </CommonButton>
      </div>
    </CommonPopoverContent>
  </CommonPopover>
</template>

<style scoped>
.grid-editor-anchor {
  width: 100%;
  height: 100%;
  background: var(--card);
  border: 1px solid var(--input);
  border-radius: var(--suite-radius-control);
  box-shadow: inset 0 0 0 2px var(--grid-active-cell);
}

.grid-popover-error {
  font-size: 12px;
  color: var(--destructive);
}
</style>
