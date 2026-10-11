<script setup lang="ts">
import { CommonSwitch } from '@suite/ui-kit';
import { onMounted, ref } from 'vue';

import { editorName, useFinisher, type EditorEmits, type EditorProps } from '../editor';

// The boolean toggle (WP 1.9 item 6): Space or a click toggles, t/y/1 and f/n/0 set it, Enter or Tab commits.
const props = withDefaults(defineProps<EditorProps>(), { initialText: undefined });
const emit = defineEmits<EditorEmits>();

const TRUE_KEYS = new Set(['t', 'y', '1']);
const FALSE_KEYS = new Set(['f', 'n', '0']);

function fromKey(key: string | undefined): boolean | null {
  const lower = key?.toLowerCase() ?? '';
  if (TRUE_KEYS.has(lower)) return true;
  if (FALSE_KEYS.has(lower)) return false;
  return null;
}

const start = props.value === true;
const checked = ref(fromKey(props.initialText) ?? start);
const finisher = useFinisher(emit, {
  validation: () => ({ ok: true, value: checked.value }),
  // A NULL starts unchecked: committing it untouched keeps NULL.
  pristine: () => props.initialText === undefined && checked.value === start,
  original: () => props.value,
});

function onKeydown(event: KeyboardEvent): void {
  if (finisher.onKeydown(event)) return;
  const set = fromKey(event.key);
  if (set === null || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  checked.value = set;
}

const root = ref<HTMLElement | null>(null);
onMounted(() => root.value?.querySelector<HTMLElement>('button')?.focus());
</script>

<template>
  <div ref="root" class="grid-editor-boolean">
    <CommonSwitch
      v-model="checked"
      data-testid="grid.editor.input"
      :aria-label="editorName(column, labels)"
      @keydown="onKeydown"
      @blur="finisher.onBlur"
    />
  </div>
</template>

<style scoped>
.grid-editor-boolean {
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  padding: 0 8px;
  background: var(--background);
}
</style>
