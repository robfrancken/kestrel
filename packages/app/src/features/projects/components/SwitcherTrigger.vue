<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';

// The Project switcher's button: white and full width, or a 38 px icon while the sidebar is collapsed, when its
// tooltip says what it shows. The dropdown trigger's attrs land on the button itself, so the menu anchors to it.
defineProps<{ collapsed?: boolean; tooltip: string }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <CommonTooltip :disabled="!collapsed">
    <CommonTooltipTrigger as-child>
      <CommonButton
        variant="outline"
        class="bg-surface-2 border-line text-text hover:bg-surface-2 dark:bg-surface-2 dark:hover:bg-surface-3 min-w-0 rounded-[8px] font-normal"
        :class="collapsed ? 'size-[38px] self-center p-0' : 'h-[40px] w-full justify-start gap-2 px-2.5'"
        v-bind="$attrs"
      >
        <slot />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent side="right">{{ tooltip }}</CommonTooltipContent>
  </CommonTooltip>
</template>
