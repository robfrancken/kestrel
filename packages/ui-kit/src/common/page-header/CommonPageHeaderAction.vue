<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): a page's main action, a near-black button (ink on the page, inverted in a
// dark theme). Everything else of CommonButton passes through; the consumer's class wins.
import { useAttrs } from 'vue';

import { CommonButton } from '../button';
import { cn } from '#ui-kit/lib/utils';

defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
const INK = 'bg-text text-surface-1 hover:bg-text/85 dark:bg-text dark:hover:bg-text/85';
</script>

<template>
  <CommonButton v-bind="attrs" :class="cn(INK, attrs.class as string | undefined)">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
  </CommonButton>
</template>
