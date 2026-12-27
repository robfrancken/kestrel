<script setup lang="ts">
import { CommonRadioCard, CommonRadioCardGroup } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ControlDescriptor } from '#app/features/settings/composables/schema';

// An enum as a row of cards, each with its name and a short line (Settings v2: the review applet's "Sessions start in" QA, Design
// and Product). A choice reads `settings.setting.<key>.choices.<value>.label` and `.hint`, which the feature that owns
// the setting declares; without them, `settings.option.<value>` or the value itself, and no line. The kit's outline
// cards, as every pick card (the UI polish pass): white, the chosen one ringed in the theme's accent.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: string;
  descriptor: ControlDescriptor;
  settingKey: string;
  invalid?: boolean;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const i18n = useI18n();
const text = (key: string, fallback: string): string => (i18n.te(key) ? i18n.t(key) : fallback);

const choices = computed(() =>
  (props.descriptor.kind === 'enum' ? props.descriptor.options : []).map((value) => {
    const base = `settings.setting.${props.settingKey}.choices.${value}`;
    return {
      value,
      label: text(`${base}.label`, text(`settings.option.${value}`, value)),
      hint: text(`${base}.hint`, ''),
    };
  }),
);
</script>

<template>
  <CommonRadioCardGroup
    :model-value="modelValue"
    class="grid-cols-1 sm:grid-cols-3"
    :data-testid="testid"
    @update:model-value="(value) => value !== undefined && emit('update', String(value))"
  >
    <CommonRadioCard
      v-for="choice in choices"
      :key="choice.value"
      variant="outline"
      :value="choice.value"
      variant="outline"
      :data-testid="`${testid}.${choice.value}`"
    >
      <template #title>{{ choice.label }}</template>
      <template v-if="choice.hint">{{ choice.hint }}</template>
    </CommonRadioCard>
  </CommonRadioCardGroup>
</template>
