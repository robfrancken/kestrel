<script setup lang="ts">
import { CommonRadioGroupItem } from '@suite/ui-kit';
import { computed } from 'vue';

// One choice of the place dialog (UI design pass, UI-5 board "ComTarget"): a card with the radio, a title and one
// sentence (the default slot). It sits in the dialog's CommonRadioGroup; the whole card is the radio's label.
const props = defineProps<{ value: string; selected: boolean; testId: string }>();
const id = computed(() => props.testId.replaceAll('.', '-'));
</script>

<template>
  <label
    :for="id"
    class="flex cursor-pointer items-center gap-3.5 rounded-xl px-4 py-3.5"
    :class="selected ? 'bg-surface-1 ring-text ring-[1.5px]' : 'bg-surface-2'"
  >
    <CommonRadioGroupItem :id="id" :value="value" :data-testid="testId" />
    <span class="grid min-w-0">
      <span class="flex min-w-0 items-center gap-1.5 font-medium"><slot name="title" /></span>
      <span class="text-text-3 text-[calc(var(--suite-ui-font-size)*13/14)]" :data-testid="`${testId}.help`">
        <slot />
      </span>
    </span>
  </label>
</template>
