<script setup lang="ts">
import { CommonNativeSelect, CommonNativeSelectOptGroup, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';

// A native select over string values with a typed update event, for the editor's many small pickers.
export interface PickOption {
  value: string;
  label: string;
}
export interface PickGroup {
  label: string;
  testId?: string;
  options: PickOption[];
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options?: PickOption[];
    groups?: PickGroup[];
    testId: string;
    label: string;
    disabled?: boolean;
  }>(),
  { options: () => [], groups: () => [], disabled: false },
);
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const value = computed({
  get: () => props.modelValue,
  set: (next) => emit('update:modelValue', String(next ?? '')),
});
</script>

<template>
  <CommonNativeSelect
    v-model="value"
    class="h-7 min-w-32 py-0 font-mono text-xs"
    :disabled="disabled"
    :aria-label="label"
    :data-testid="testId"
  >
    <CommonNativeSelectOption v-for="option in options" :key="option.value" :value="option.value">{{
      option.label
    }}</CommonNativeSelectOption>
    <CommonNativeSelectOptGroup
      v-for="group in groups"
      :key="group.label"
      :label="group.label"
      :data-testid="group.testId"
    >
      <CommonNativeSelectOption v-for="option in group.options" :key="option.value" :value="option.value">{{
        option.label
      }}</CommonNativeSelectOption>
    </CommonNativeSelectOptGroup>
  </CommonNativeSelect>
</template>
