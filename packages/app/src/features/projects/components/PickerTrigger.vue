<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';

// A picker's button in the title bar: its label truncates in a narrow window, and the tooltip shows it whole.
defineProps<{ label: string; tooltip: string }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonButton variant="ghost" size="xs" class="h-6 max-w-48 min-w-0 font-normal" v-bind="$attrs">
        <slot />
        <span class="truncate">{{ label }}</span>
        <ChevronDown class="size-3 shrink-0 opacity-60" aria-hidden="true" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent>{{ tooltip }}</CommonTooltipContent>
  </CommonTooltip>
</template>
