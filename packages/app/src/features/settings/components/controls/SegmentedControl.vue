<script setup lang="ts">
import { CommonSegmented } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ControlDescriptor } from '#app/features/settings/composables/schema';

// An enum of two or three as a segmented control (Settings v2: "segmented tabs for 2–3 choices"). Options read
// `settings.option.<value>`, else the value itself. SettingRow names it with the row's label (aria-labelledby).
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: string;
  descriptor: ControlDescriptor;
  invalid?: boolean;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const i18n = useI18n();
const options = computed(() =>
  (props.descriptor.kind === 'enum' ? props.descriptor.options : []).map((value) => ({
    value,
    label: i18n.te(`settings.option.${value}`) ? i18n.t(`settings.option.${value}`) : value,
  })),
);
</script>

<template>
  <CommonSegmented
    :id="id"
    :model-value="modelValue"
    :options="options"
    :data-testid="testid"
    @update:model-value="emit('update', $event)"
  />
</template>
