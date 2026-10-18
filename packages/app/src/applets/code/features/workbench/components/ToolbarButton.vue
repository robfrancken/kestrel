<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

defineOptions({ inheritAttrs: false });

// A toolbar button with a tooltip naming the action and its shortcut (spec 03 §7.3). `primary` is the toolbar's one
// filled button, with its shortcut's keycap; the others are outlined (design-language design §3 item 3). Its name is
// its aria-label, so the visible label may be hidden in a narrow toolbar.
defineProps<{
  label: string;
  icon: Component;
  commandId: string;
  disabled?: boolean;
  primary?: boolean;
  /** Classes for the visible label and the keycap: the toolbar hides them as it narrows (container queries). */
  labelClass?: string;
  keycapClass?: string;
}>();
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
        <span :class="labelClass">{{ label }}</span>
        <ShortcutHint
          v-if="primary"
          :command-id="commandId"
          :class="['ml-1', keycapClass]"
          aria-hidden="true"
        />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2">
      <span>{{ label }}</span>
      <ShortcutHint :command-id="commandId" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>
