<script setup lang="ts">
import { CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, onMounted, ref } from 'vue';

import { editorName, useFinisher, type EditorEmits, type EditorProps } from '../editor';
import { editText, validate } from '../validate';

// The enum select (WP 1.9 item 6): only the column's enumValues. A native select keeps Enter, Escape and Tab in
// the editor's hands and needs no popup layer per edit.
const props = withDefaults(defineProps<EditorProps>(), { initialText: undefined });
const emit = defineEmits<EditorEmits>();

const values = computed(() => props.column.enumValues ?? []);

function initial(): string {
  const typed = props.initialText?.toLowerCase();
  if (typed) {
    const match = values.value.find((value) => value.toLowerCase().startsWith(typed));
    if (match !== undefined) return match;
  }
  const current = editText(props.value);
  return values.value.includes(current) ? current : (values.value[0] ?? '');
}

const selected = ref(initial());
const finisher = useFinisher(emit, () => validate(props.column, selected.value));

const root = ref<HTMLElement | null>(null);
onMounted(() => root.value?.querySelector('select')?.focus());
</script>

<template>
  <div ref="root" class="grid-editor-enum">
    <CommonNativeSelect
      v-model="selected"
      data-testid="grid.editor.input"
      class="h-full rounded-none py-0 text-xs shadow-none"
      :aria-label="editorName(column, labels)"
      @keydown="finisher.onKeydown"
      @blur="finisher.onBlur"
    >
      <CommonNativeSelectOption v-for="option in values" :key="option" :value="option">
        {{ option }}
      </CommonNativeSelectOption>
    </CommonNativeSelect>
  </div>
</template>

<style scoped>
.grid-editor-enum {
  width: 100%;
  height: 100%;
}
</style>
