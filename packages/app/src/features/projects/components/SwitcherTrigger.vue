<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';

// The sidebar switchers' button. The Project switcher's is white and full width, or a 38 px icon while the sidebar is
// collapsed, when its tooltip says what it shows; the environment switcher's (`slim`) is a quiet 30 px line under it.
// The dropdown trigger's attrs land on the button itself, so the menu anchors to it.
defineProps<{ collapsed?: boolean; tooltip: string; slim?: boolean }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <CommonTooltip :disabled="!collapsed">
    <CommonTooltipTrigger as-child>
      <CommonButton
        v-if="slim"
        variant="ghost"
        class="text-text-2 hover:bg-surface-3 hover:text-text dark:hover:bg-surface-3 mt-1 h-[30px] min-w-0 rounded-[8px] font-normal"
        :class="collapsed ? 'size-[30px] self-center p-0' : 'w-full justify-start gap-2 px-2.5'"
        v-bind="$attrs"
      >
        <slot />
      </CommonButton>
      <CommonButton
        v-else
        variant="outline"
        class="bg-background border-line text-text hover:bg-background dark:bg-background dark:hover:bg-surface-3 min-w-0 rounded-[8px] font-normal"
        :class="collapsed ? 'size-[38px] self-center p-0' : 'h-[40px] w-full justify-start gap-2 px-2.5'"
        v-bind="$attrs"
      >
        <slot />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent side="right">{{ tooltip }}</CommonTooltipContent>
  </CommonTooltip>
</template>
