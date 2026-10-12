<script setup lang="ts">
import { CommonInput, CommonTextarea } from '@suite/ui-kit';

// Text, and kinds kept as text (uuid, dates, times, intervals, other): multi-line for text, one line otherwise.
// The value is committed on change (blur), as typed.
defineProps<{
  text: string;
  multiline: boolean;
  readOnly: boolean;
  testId: string;
  label: string;
  numeric?: boolean;
}>();
const emit = defineEmits<{ commit: [text: string] }>();
const read = (event: Event): string => (event.target as HTMLInputElement | HTMLTextAreaElement).value;
</script>

<template>
  <CommonTextarea
    v-if="multiline"
    :model-value="text"
    :readonly="readOnly"
    rows="3"
    class="min-h-16 font-mono text-xs"
    :aria-label="label"
    :data-testid="testId"
    @change="(e: Event) => emit('commit', read(e))"
  />
  <CommonInput
    v-else
    :model-value="text"
    :readonly="readOnly"
    class="h-7 font-mono text-xs"
    :inputmode="numeric ? 'decimal' : undefined"
    :aria-label="label"
    :data-testid="testId"
    @change="(e: Event) => emit('commit', read(e))"
  />
</template>
