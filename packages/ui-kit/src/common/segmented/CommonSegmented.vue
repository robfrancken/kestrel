<script setup lang="ts">
// Written by hand (UI design pass §1b, Settings v2): a choice of two or three as a segmented control, a grey track with
// the chosen option raised in white (the segmented tabs' look). It is a radio group, so the arrows move between the
// options and assistive technology hears one choice; the consumer names it (`aria-label` or `aria-labelledby`). Each
// option's test id is the control's plus `.<value>`. An option with a `tone` fills with that tone's colour when chosen
// (Settings v2's level control: Runs freely green, Asks first amber…).
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui';
import { useAttrs } from 'vue';

import { TONE_COLOR, type StatusTone } from '#ui-kit/common/status-line/tones';
import { TEXT_SMALL } from '#ui-kit/lib/variants';
import { childTestId } from '../child-test-id';

defineOptions({ inheritAttrs: false });
const { modelValue, options } = defineProps<{
  modelValue: string;
  options: readonly { value: string; label: string; tone?: StatusTone }[];
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const attrs = useAttrs();
</script>

<template>
  <RadioGroupRoot
    v-bind="attrs"
    data-slot="segmented"
    orientation="horizontal"
    :model-value="modelValue"
    class="bg-neutral-soft inline-flex w-fit gap-0.5 rounded-[12px] p-[3px]"
    @update:model-value="(value) => emit('update:modelValue', String(value))"
  >
    <RadioGroupItem
      v-for="option in options"
      :key="option.value"
      :value="option.value"
      :data-testid="childTestId(attrs, option.value)"
      :data-tone="option.tone"
      :style="option.tone ? { '--segment': TONE_COLOR[option.tone] } : undefined"
      class="text-text-2 hover:text-text data-[state=checked]:bg-background data-[state=checked]:text-text dark:data-[state=checked]:bg-surface-3 focus-visible:ring-ring/50 h-[28px] rounded-[9px] px-3 font-medium whitespace-nowrap outline-none focus-visible:ring-3 data-[state=checked]:shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)]"
      :class="[
        TEXT_SMALL,
        option.tone &&
          'data-[state=checked]:bg-(--segment) data-[state=checked]:text-background dark:data-[state=checked]:bg-(--segment) data-[state=checked]:shadow-none',
      ]"
      >{{ option.label }}</RadioGroupItem
    >
  </RadioGroupRoot>
</template>
