<script setup lang="ts">
import { CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { ControlDescriptor } from '#app/features/settings/composables/schema';
import SettingControl from './SettingControl.vue';

// An object of simple values → one control per field (safety.defaultLevels: a select per environment). Field names
// read `settings.field.<name>`, else the name itself.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: Record<string, unknown>;
  fields: { name: string; control: ControlDescriptor }[];
}>();
const emit = defineEmits<{ update: [value: Record<string, unknown>] }>();
const i18n = useI18n();
const label = (name: string): string =>
  i18n.te(`settings.field.${name}`) ? i18n.t(`settings.field.${name}`) : name;
</script>

<template>
  <div :id="id" class="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2" :data-testid="testid">
    <template v-for="field in fields" :key="field.name">
      <CommonLabel :for="`${id}-${field.name}`">{{ label(field.name) }}</CommonLabel>
      <SettingControl
        :id="`${id}-${field.name}`"
        :testid="`${testid.replace(/\.control$/, '')}.${field.name}`"
        :descriptor="field.control"
        :model-value="props.modelValue[field.name]"
        @update="(value) => emit('update', { ...props.modelValue, [field.name]: value })"
      />
    </template>
  </div>
</template>
