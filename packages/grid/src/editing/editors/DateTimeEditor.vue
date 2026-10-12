<script setup lang="ts">
import { computed } from 'vue';

import type { EditorEmits, EditorProps } from '../editor';
import TextEditor from './TextEditor.vue';

// Dates, times and timestamps (WP 1.9 item 6): edited as the raw text the database stores, validated per kind.
// The value is never parsed into a Date, so nothing is shifted between time zones.
const props = withDefaults(defineProps<EditorProps>(), { initialText: undefined });
const emit = defineEmits<EditorEmits>();

const FORMATS: Record<string, string> = {
  date: 'YYYY-MM-DD',
  time: 'HH:MM:SS',
  timestamp: 'YYYY-MM-DD HH:MM:SS',
};
const placeholder = computed(() => FORMATS[props.column.kind]);
</script>

<template>
  <TextEditor
    v-bind="props"
    :placeholder="placeholder"
    @commit="(value, move) => emit('commit', value, move)"
    @cancel="emit('cancel')"
  />
</template>
