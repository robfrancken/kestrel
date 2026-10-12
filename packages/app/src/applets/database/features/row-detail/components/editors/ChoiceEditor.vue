<script setup lang="ts">
import { CommonNativeSelect, CommonNativeSelectOption, CommonSwitch } from '@suite/ui-kit';

// Booleans (a switch) and enums (a list of the allowed values).
defineProps<{
  kind: 'boolean' | 'enum';
  value: boolean | string | null;
  options: string[];
  readOnly: boolean;
  testId: string;
  label: string;
  pickLabel: string;
}>();
const emit = defineEmits<{ commit: [value: boolean | string] }>();
</script>

<template>
  <CommonSwitch
    v-if="kind === 'boolean'"
    :model-value="value === true"
    :disabled="readOnly"
    :aria-label="label"
    :data-testid="testId"
    @update:model-value="(on: boolean) => emit('commit', on)"
  />
  <CommonNativeSelect
    v-else
    :model-value="typeof value === 'string' ? value : ''"
    :disabled="readOnly"
    class="h-7"
    :aria-label="label"
    :data-testid="testId"
    @change="(e: Event) => emit('commit', (e.target as HTMLSelectElement).value)"
  >
    <CommonNativeSelectOption v-if="typeof value !== 'string'" value="">{{
      pickLabel
    }}</CommonNativeSelectOption>
    <CommonNativeSelectOption v-for="option in options" :key="option" :value="option">
      {{ option }}
    </CommonNativeSelectOption>
  </CommonNativeSelect>
</template>
