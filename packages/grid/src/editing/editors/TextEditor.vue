<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { computed, onMounted, ref } from 'vue';

import { editorName, errorText, useFinisher, type EditorEmits, type EditorProps } from '../editor';
import { editText, validate } from '../validate';

// The one-line in-cell editor (WP 1.9 item 6): text, and through NumberEditor and DateTimeEditor every kind that
// is typed as text. It validates on every input; an invalid value shows its error inline and blocks the commit.

const props = withDefaults(
  defineProps<
    EditorProps & { align?: 'left' | 'right'; inputmode?: 'text' | 'decimal'; placeholder?: string }
  >(),
  { initialText: undefined, align: 'left', inputmode: 'text', placeholder: undefined },
);
const emit = defineEmits<EditorEmits>();

const start = editText(props.value);
const text = ref(props.initialText ?? start);
const validation = computed(() => validate(props.column, text.value, props.value));
const error = computed(() => (validation.value.ok ? null : errorText(validation.value.error, props.labels)));
const finisher = useFinisher(emit, {
  validation: () => validation.value,
  pristine: () => props.initialText === undefined && text.value === start,
  original: () => props.value,
});

const root = ref<HTMLElement | null>(null);
onMounted(() => {
  const input = root.value?.querySelector('input');
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
});
</script>

<template>
  <div ref="root" class="grid-editor">
    <CommonInput
      v-model="text"
      data-testid="grid.editor.input"
      class="grid-editor-input h-full rounded-none px-2 py-0 text-xs shadow-none md:text-xs"
      :class="align === 'right' ? 'text-right tabular-nums' : ''"
      :inputmode="inputmode"
      :placeholder="placeholder"
      :aria-label="editorName(column, labels)"
      :aria-invalid="error ? 'true' : undefined"
      autocomplete="off"
      spellcheck="false"
      @keydown="finisher.onKeydown"
      @blur="finisher.onBlur"
    />
    <span v-if="error" data-testid="grid.editor.error" role="alert" class="grid-editor-error">{{
      error
    }}</span>
  </div>
</template>

<style scoped>
.grid-editor {
  position: relative;
  width: 100%;
  height: 100%;
}

.grid-editor-error {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 1;
  padding: 2px 6px;
  font-family: var(--font-sans, inherit);
  font-size: 11px;
  white-space: nowrap;
  color: var(--destructive);
  background: var(--popover);
  border: 1px solid var(--destructive);
  border-radius: 3px;
}
</style>
