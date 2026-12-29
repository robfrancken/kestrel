<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';

// number → number input with its range (WP 2.7 item 2), and its unit after it when it has one (Settings v2). Applies on change (Enter or leaving the field); a rejected
// value stays in the field so it can be corrected. Every number field is one width, with room for a unit after it
// whether or not it has one, so the fields of a page end on one edge (the polish pass, 2026-12-24).
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: number;
  min: number | null;
  max: number | null;
  invalid?: boolean;
  /** Its unit, in grey after it (Settings v2: "13 px"). */
  unit?: string;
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
  <span class="inline-flex items-center gap-2">
    <CommonInput
      :id="id"
      :model-value="text"
      type="number"
      inputmode="numeric"
      :min="min ?? undefined"
      :max="max ?? undefined"
      :aria-invalid="invalid ? 'true' : undefined"
      :data-testid="testid"
      class="w-24"
      @update:model-value="onInput"
      @change="onChange"
    />
    <span
      class="text-text-3 min-w-14 text-xs"
      :aria-hidden="unit ? undefined : 'true'"
      data-slot="number-unit"
      >{{ unit }}</span
    >
  </span>
</template>
