<script setup lang="ts">
import { CommonTextarea } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';

// JSON, pretty-printed, checked as it is typed (WP 2.2 item 9). Only valid JSON is committed, as the text typed.
const props = defineProps<{ text: string; readOnly: boolean; testId: string; label: string }>();
const emit = defineEmits<{ commit: [text: string]; error: [message: string | null] }>();

const pretty = (raw: string): string => {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
};
const current = shallowRef(pretty(props.text));
watch(
  () => props.text,
  (raw) => {
    if (JSON.stringify(safeParse(raw)) !== JSON.stringify(safeParse(current.value)))
      current.value = pretty(raw);
  },
);
function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
function check(raw: string): string | null {
  try {
    JSON.parse(raw);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
const lines = computed(() => Math.min(12, Math.max(3, current.value.split('\n').length)));

function onInput(event: Event): void {
  current.value = (event.target as HTMLTextAreaElement).value;
  emit('error', check(current.value));
}
function onChange(event: Event): void {
  const raw = (event.target as HTMLTextAreaElement).value;
  current.value = raw;
  const error = check(raw);
  emit('error', error);
  if (error === null) emit('commit', raw);
}
</script>

<template>
  <CommonTextarea
    :model-value="current"
    :readonly="readOnly"
    :rows="lines"
    class="font-mono text-xs"
    :aria-label="label"
    :data-testid="testId"
    @input="onInput"
    @change="onChange"
  />
</template>
