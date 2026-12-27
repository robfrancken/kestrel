<script setup lang="ts">
// Written by hand (UI design pass; boards ComTarget, OutBranch, AirFinish): one choice of a CommonRadioCardGroup, a
// card with the radio, a title (the `title` slot) and one sentence (the default slot). The whole card is the radio's
// label and the sentence its description. The consumer's `data-testid` and aria attributes go on the radio, the
// focusable part; the sentence takes the test id plus `.help`. The chosen card is white with a dark ring, the rest a
// soft grey, and a disabled card fades; all of it follows the radio's own state, so the card needs no `selected` prop.
// `variant` "outline" (the UI polish pass, 2026-12-24; boards NebAdd, ComTarget, AirFinish) draws every card white with
// a hairline edge and the chosen one with the accent ring. `indicator` false leaves the radio circle out of sight, as
// NebAdd's cards have none: the radio stays, a transparent layer over the whole card, so a click anywhere on the card
// lands on it, the keyboard and screen readers keep it, and the card shows its focus.
import { computed, useAttrs, useId } from 'vue';

import { PICK_CARD } from '#ui-kit/lib/variants';
import { childTestId } from '../child-test-id';
import { CommonRadioGroupItem } from '../radio-group';

defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    value: string;
    disabled?: boolean;
    /** The radio's id; one is made up without it. */
    id?: string;
    variant?: 'soft' | 'outline';
    /** Show the radio circle; without it, the card shows the focus. */
    indicator?: boolean;
  }>(),
  { variant: 'soft', indicator: true, id: undefined },
);
const attrs = useAttrs();
const ownId = useId();
const radioId = computed(() => props.id ?? `radio-card-${ownId}`);
const helpId = computed(() => `${radioId.value}-help`);

const LOOK = {
  soft: 'rounded-[10px] bg-surface-3/60 has-[[role=radio][aria-checked=true]]:bg-background has-[[role=radio][aria-checked=true]]:ring-[1.5px] has-[[role=radio][aria-checked=true]]:ring-text',
  outline: `${PICK_CARD} has-[[role=radio][aria-checked=true]]:border-transparent has-[[role=radio][aria-checked=true]]:ring-2 has-[[role=radio][aria-checked=true]]:ring-accent-strong`,
};
/** The card's own focus ring, when the radio that would show it is out of sight. */
const CARD_FOCUS = 'has-[[role=radio]:focus-visible]:ring-3 has-[[role=radio]:focus-visible]:ring-ring/50';
/** The radio out of sight: a transparent layer over the card, even when disabled (shadcn fades it to 50%). */
const HIDDEN_RADIO = 'absolute inset-0 size-full aspect-auto rounded-[inherit] opacity-0 disabled:opacity-0';
</script>

<template>
  <label
    :for="radioId"
    data-slot="radio-card"
    :data-variant="variant"
    class="relative flex cursor-pointer items-center gap-3 px-3.5 py-3 has-disabled:cursor-default has-disabled:opacity-60"
    :class="[LOOK[variant], !indicator && CARD_FOCUS]"
  >
    <CommonRadioGroupItem
      v-bind="attrs"
      :id="radioId"
      :class="!indicator && HIDDEN_RADIO"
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
