<script setup lang="ts">
// Written by hand (UI design pass; boards ComTarget, OutBranch, AirFinish): one choice of a CommonRadioCardGroup, a
// card with the radio, a title (the `title` slot) and one sentence (the default slot). The whole card is the radio's
// label and the sentence its description. The consumer's `data-testid` and aria attributes go on the radio, the
// focusable part; the sentence takes the test id plus `.help`. The chosen card is white with a dark ring, the rest a
// soft grey, and a disabled card fades; all of it follows the radio's own state, so the card needs no `selected` prop.
import { computed, useAttrs, useId } from 'vue';

import { childTestId } from '../child-test-id';
import { CommonRadioGroupItem } from '../radio-group';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  value: string;
  disabled?: boolean;
  /** The radio's id; one is made up without it. */
  id?: string;
}>();
const attrs = useAttrs();
const ownId = useId();
const radioId = computed(() => props.id ?? `radio-card-${ownId}`);
const helpId = computed(() => `${radioId.value}-help`);
</script>

<template>
  <label
    :for="radioId"
    data-slot="radio-card"
    class="bg-surface-3/60 has-[[role=radio][aria-checked=true]]:bg-background has-[[role=radio][aria-checked=true]]:ring-text flex cursor-pointer items-center gap-3 rounded-[10px] px-3.5 py-3 has-disabled:cursor-default has-disabled:opacity-60 has-[[role=radio][aria-checked=true]]:ring-[1.5px]"
  >
    <CommonRadioGroupItem
      v-bind="attrs"
      :id="radioId"
      :value="value"
      :disabled="disabled"
      :aria-describedby="$slots.default ? helpId : undefined"
    />
    <span class="grid min-w-0">
      <span class="text-text flex min-w-0 items-center gap-1.5 text-sm font-medium"
        ><slot name="title"
      /></span>
      <span
        v-if="$slots.default"
        :id="helpId"
        data-slot="radio-card-help"
        class="text-text-3 text-xs"
        :data-testid="childTestId(attrs, 'help')"
        ><slot
      /></span>
    </span>
  </label>
</template>
