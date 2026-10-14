<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';

// A picker's button in the title bar (design-language design §3 item 1): outlined, 28 px. Its label truncates in a
// narrow window, and the tooltip shows it whole. A `bare` trigger draws only its slot (the environment pill).
defineProps<{ label: string; tooltip: string; bare?: boolean }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonButton
        v-if="bare"
        variant="ghost"
        class="h-[28px] max-w-48 min-w-0 rounded-md p-0 hover:bg-transparent"
        v-bind="$attrs"
      >
        <slot />
      </CommonButton>
      <CommonButton
        v-else
        variant="outline"
        class="bg-surface-1 border-line-strong h-[28px] max-w-48 min-w-0 gap-1.5 rounded-md px-2.5 font-semibold"
        v-bind="$attrs"
      >
        <slot />
        <span class="truncate">{{ label }}</span>
        <ChevronDown class="text-text-3 size-3 shrink-0" aria-hidden="true" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent>{{ tooltip }}</CommonTooltipContent>
  </CommonTooltip>
</template>
