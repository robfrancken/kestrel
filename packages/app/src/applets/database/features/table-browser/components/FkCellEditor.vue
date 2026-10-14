<script setup lang="ts">
import type { EditMove, EditorSlotProps } from '@suite/grid';
import { computed, shallowRef } from 'vue';

import { cellText, ForeignKeyPicker, type ForeignKeyPickerLabels } from '../../../../../shared/foreign-keys';
import type { ForeignKeyOption } from '../../../../../shell/types';
import type { TableForeignKeys } from '../composables/fk';

// The grid's editor for a foreign-key column (database 1.x §3.1, DATA-12): the picker in the cell. A pick stages
// every column of the key as one undo step, then ends the edit; typed text commits like the plain editor (same
// validation); Escape cancels; focus leaving commits valid text and drops the rest, like the plain editor's blur.
const props = defineProps<{
  editor: EditorSlotProps;
  foreignKeys: TableForeignKeys;
  labels: ForeignKeyPickerLabels;
}>();

const lookup = computed(() => props.foreignKeys.lookup(props.editor.column.key));
const initialText = computed(() => {
  const { initialText: typed, value } = props.editor;
  if (typed !== undefined) return typed;
  return value === null || value === undefined ? '' : cellText(value).full;
});
const error = shallowRef<string | null>(null);

function onPick(option: ForeignKeyOption | null, move: EditMove): void {
  const picked = lookup.value;
  if (!picked) return;
  props.foreignKeys.pick(props.editor.row, picked, option);
  props.editor.finish(move);
}

function onText(text: string, move: EditMove): void {
  const result = props.editor.validate(text);
  if (result.ok) props.editor.commit(result.value, move);
  else if (move === 'blur') props.editor.finish('blur');
  else error.value = result.message;
}
</script>

<template>
  <ForeignKeyPicker
    v-if="lookup"
    :lookup="lookup"
    :initial-text="initialText"
    :allow-null="foreignKeys.allowsNull(editor.column.key)"
    :labels="labels"
    :error="error"
    variant="cell"
    @pick="onPick"
    @text="onText"
    @cancel="editor.finish('none')"
  />
</template>
