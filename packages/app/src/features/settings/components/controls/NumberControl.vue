<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';

// number → number input with its range (WP 2.7 item 2). Applies on change (Enter or leaving the field); a rejected
// value stays in the field so it can be corrected.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: number;
  min: number | null;
  max: number | null;
  invalid?: boolean;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const text = shallowRef('');
const onInput = (value: string | number): void => {
  text.value = String(value);
};
// The input's own value: its model update arrives a tick after the native event.
const onChange = (event: Event): void => {
  text.value = (event.target as HTMLInputElement).value;
  emit('update', text.value);
};
watch(
  () => props.modelValue,
  (value) => (text.value = String(value)),
  { immediate: true },
);
</script>

<template>
  <CommonInput
    :id="id"
    :model-value="text"
    type="number"
    inputmode="numeric"
    :min="min ?? undefined"
    :max="max ?? undefined"
    :aria-invalid="invalid ? 'true' : undefined"
    :data-testid="testid"
    class="w-36"
    @update:model-value="onInput"
    @change="onChange"
  />
</template>
