<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

defineOptions({ inheritAttrs: false });

// A toolbar button with a tooltip naming the action and its shortcut (spec 03 §7.3). `primary` is the toolbar's one
// filled button, with its shortcut's keycap; the others are outlined (design-language design §3 item 3).
defineProps<{ label: string; icon: Component; commandId: string; disabled?: boolean; primary?: boolean }>();
defineEmits<{ click: [] }>();
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonButton
        :variant="primary ? 'default' : 'outline'"
        size="sm"
        class="h-[30px] shrink-0"
        :disabled="disabled"
        :aria-label="label"
        v-bind="$attrs"
        @click="$emit('click')"
      >
        <component :is="icon" class="size-4" aria-hidden="true" />
        <span>{{ label }}</span>
        <ShortcutHint v-if="primary" :command-id="commandId" class="ml-1" aria-hidden="true" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2">
      <span>{{ label }}</span>
      <ShortcutHint :command-id="commandId" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>
