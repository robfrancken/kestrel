<script setup lang="ts">
import type { ControlDescriptor } from '#app/features/settings/composables/schema';
import EnumListControl from './EnumListControl.vue';
import LanguageControl from './LanguageControl.vue';
import NumberControl from './NumberControl.vue';
import ObjectControl from './ObjectControl.vue';
import RecordControl from './RecordControl.vue';
import SelectControl from './SelectControl.vue';
import SwitchControl from './SwitchControl.vue';
import TextControl from './TextControl.vue';

// Picks the control for a descriptor (WP 2.7 item 2).
defineProps<{
  id: string;
  testid: string;
  descriptor: ControlDescriptor;
  modelValue: unknown;
  invalid?: boolean;
  /** A number's unit (Settings v2). */
  unit?: string;
}>();
const emit = defineEmits<{ update: [value: unknown] }>();
</script>

<template>
  <SwitchControl
    v-if="descriptor.kind === 'boolean'"
    :id="id"
    :testid="testid"
    :model-value="modelValue === true"
    @update="emit('update', $event)"
  />
  <SelectControl
    v-else-if="descriptor.kind === 'enum'"
    :id="id"
    :testid="testid"
    :model-value="String(modelValue)"
    :options="descriptor.options"
    :invalid="invalid"
    @update="emit('update', $event)"
  />
  <EnumListControl
    v-else-if="descriptor.kind === 'enumList'"
    :id="id"
    :testid="testid"
    :model-value="(modelValue ?? []) as string[]"
    :options="descriptor.options"
    @update="emit('update', $event)"
  />
  <NumberControl
    v-else-if="descriptor.kind === 'number'"
    :id="id"
    :testid="testid"
    :model-value="Number(modelValue)"
    :min="descriptor.min"
    :max="descriptor.max"
    :invalid="invalid"
    :unit="unit"
    @update="emit('update', $event)"
  />
  <TextControl
    v-else-if="descriptor.kind === 'string'"
    :id="id"
    :testid="testid"
    :model-value="String(modelValue ?? '')"
    :invalid="invalid"
    @update="emit('update', $event)"
  />
  <LanguageControl
    v-else-if="descriptor.kind === 'language'"
    :id="id"
    :testid="testid"
    :model-value="String(modelValue ?? 'system')"
    :invalid="invalid"
    @update="emit('update', $event)"
  />
  <RecordControl
    v-else-if="descriptor.kind === 'record'"
    :id="id"
    :testid="testid"
    :model-value="(modelValue ?? {}) as Record<string, string>"
    @update="emit('update', $event)"
  />
  <ObjectControl
    v-else-if="descriptor.kind === 'object'"
    :id="id"
    :testid="testid"
    :model-value="(modelValue ?? {}) as Record<string, unknown>"
    :fields="descriptor.fields"
    @update="emit('update', $event)"
  />
</template>
