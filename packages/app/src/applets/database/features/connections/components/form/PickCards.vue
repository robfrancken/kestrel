<script setup lang="ts" generic="T extends string">
import { computed } from 'vue';

import { PICK_CARD } from './cards';

// A row of pick cards for the connection form (board NebAdd): a radio group whose choices are cards, all drawn alike
// (white, a hairline edge, the chosen one with the accent ring), each a title (slot `title`) over one short line (the
// default slot). The form draws them itself: the kit's CommonRadioCard fills the unchosen ones grey. The arrows move
// the choice and the focus, past disabled cards, as a radio group's do; a disabled group keeps its choice shown.
const props = defineProps<{
  modelValue: T;
  options: readonly T[];
  /** The group's test id; each card's is `<testId>.<option>`, its line `<testId>.<option>.help`. */
  testId: string;
  labelledby: string;
  disabled?: boolean;
  /** Options that can't be picked, shown faded. */
  disabledOptions?: readonly T[];
}>();
const emit = defineEmits<{ 'update:modelValue': [value: T] }>();

const blocked = (option: T): boolean =>
  props.disabled === true || (props.disabledOptions ?? []).includes(option);
const cardId = (option: T): string => `${props.testId.replaceAll('.', '-')}-${option}`;
const enabled = computed(() => props.options.filter((option) => !blocked(option)));
/** The card Tab reaches: the chosen one, or the first that can be picked. */
const tabStop = computed(() =>
  enabled.value.includes(props.modelValue) ? props.modelValue : enabled.value[0],
);

function pick(option: T): void {
  if (!blocked(option) && option !== props.modelValue) emit('update:modelValue', option);
}

function onKey(event: KeyboardEvent, option: T): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0 || enabled.value.length === 0) return;
  event.preventDefault();
  const at = enabled.value.indexOf(option);
  const next = enabled.value[(at + step + enabled.value.length) % enabled.value.length];
  if (next === undefined) return;
  pick(next);
  document.getElementById(cardId(next))?.focus();
}
</script>

<template>
  <div role="radiogroup" :aria-labelledby="labelledby" :data-testid="testId">
    <button
      v-for="option in options"
      :id="cardId(option)"
      :key="option"
      type="button"
      role="radio"
      :aria-checked="option === modelValue"
      :aria-describedby="`${cardId(option)}-help`"
      :tabindex="option === tabStop ? 0 : -1"
      :disabled="blocked(option)"
      :class="PICK_CARD"
      class="flex flex-col items-start gap-1 px-3.5 py-3 text-left"
      :data-testid="`${testId}.${option}`"
      @click="pick(option)"
      @keydown="onKey($event, option)"
    >
      <span class="text-text flex min-w-0 items-center gap-2 text-sm font-medium"
        ><slot name="title" :option="option"
      /></span>
      <span
        :id="`${cardId(option)}-help`"
        class="text-text-3 text-xs"
        :data-testid="`${testId}.${option}.help`"
        ><slot :option="option"
      /></span>
    </button>
  </div>
</template>
