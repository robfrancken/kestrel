<script setup lang="ts">
import { CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// enum → select (WP 2.7 item 2). Options read `settings.option.<value>`, else the value itself.
defineProps<{ id: string; testid: string; modelValue: string; options: string[]; invalid?: boolean }>();
const emit = defineEmits<{ update: [value: string] }>();
const i18n = useI18n();
// The select's own value: its model update arrives a tick after the native event.
const onChange = (event: Event): void => emit('update', (event.target as HTMLSelectElement).value);
const label = (option: string): string =>
  i18n.te(`settings.option.${option}`) ? i18n.t(`settings.option.${option}`) : option;
</script>

<template>
  <CommonNativeSelect
    :id="id"
    :model-value="modelValue"
    :aria-invalid="invalid ? 'true' : undefined"
    :data-testid="testid"
    class="min-w-48"
    @change="onChange"
  >
    <CommonNativeSelectOption v-for="option in options" :key="option" :value="option">{{
      label(option)
    }}</CommonNativeSelectOption>
  </CommonNativeSelect>
</template>
