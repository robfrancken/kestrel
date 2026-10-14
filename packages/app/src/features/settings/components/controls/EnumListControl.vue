<script setup lang="ts">
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// An array of an enum → one checkbox per option (protection.confirmTags: an environment tag each). Options read
// `settings.field.<value>`, else `settings.option.<value>`, else the value itself. The list keeps the options' order.
const props = defineProps<{ id: string; testid: string; modelValue: string[]; options: string[] }>();
const emit = defineEmits<{ update: [value: string[]] }>();
const i18n = useI18n();
const label = (option: string): string =>
  i18n.te(`settings.field.${option}`)
    ? i18n.t(`settings.field.${option}`)
    : i18n.te(`settings.option.${option}`)
      ? i18n.t(`settings.option.${option}`)
      : option;

function toggle(option: string, on: boolean): void {
  const chosen = new Set(props.modelValue);
  if (on) chosen.add(option);
  else chosen.delete(option);
  emit(
    'update',
    props.options.filter((o) => chosen.has(o)),
  );
}
</script>

<template>
  <div :id="id" class="flex flex-wrap gap-x-5 gap-y-2" :data-testid="testid">
    <div v-for="option in options" :key="option" class="flex items-center gap-2">
      <CommonCheckbox
        :id="`${id}-${option}`"
        :model-value="modelValue.includes(option)"
        :data-testid="`${testid.replace(/\.control$/, '')}.${option}`"
        @update:model-value="(value: boolean | 'indeterminate') => toggle(option, value === true)"
      />
      <CommonLabel :for="`${id}-${option}`">{{ label(option) }}</CommonLabel>
    </div>
  </div>
</template>
