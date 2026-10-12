<script setup lang="ts">
import type { EditorEmits, EditorProps } from '../editor';
import TextEditor from './TextEditor.vue';

// Numbers, bigint and decimal (WP 1.9 item 6): right-aligned text, validated per kind. bigint and decimal stay
// exact text all the way to the EditValue.
const props = withDefaults(defineProps<EditorProps>(), { initialText: undefined });
const emit = defineEmits<EditorEmits>();
</script>

<template>
  <TextEditor
    v-bind="props"
    align="right"
    inputmode="decimal"
    @commit="(value, move) => emit('commit', value, move)"
    @cancel="emit('cancel')"
  />
</template>
