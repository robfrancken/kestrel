<script setup lang="ts">
// Written by hand (UI design pass): the radio group that holds CommonRadioCards, stacked 8px apart. It is
// CommonRadioGroup, so it takes its v-model, aria-label or aria-labelledby, and the arrows move between the cards; it
// may hold other content beside them, such as a "More" fold with further cards.
import type { RadioGroupRootEmits, RadioGroupRootProps } from 'reka-ui';
import { useForwardPropsEmits } from 'reka-ui';

import { CommonRadioGroup } from '../radio-group';

const props = defineProps<RadioGroupRootProps>();
const emits = defineEmits<RadioGroupRootEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
  <CommonRadioGroup v-bind="forwarded" data-slot="radio-card-group" class="grid gap-2">
    <slot />
  </CommonRadioGroup>
</template>
