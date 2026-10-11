<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';

// string → input (WP 2.7 item 2). Applies on change (Enter or leaving the field).
const props = defineProps<{ id: string; testid: string; modelValue: string; invalid?: boolean }>();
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
  (value) => (text.value = value),
  { immediate: true },
);
</script>

<template>
  <CommonInput
    :id="id"
    :model-value="text"
    :aria-invalid="invalid ? 'true' : undefined"
    :data-testid="testid"
    class="w-64"
    @update:model-value="onInput"
    @change="onChange"
  />
</template>
