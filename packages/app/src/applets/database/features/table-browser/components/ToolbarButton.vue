<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

import ShortcutHint from '../../../../../shared/components/ShortcutHint.vue';

// A toolbar button (spec 03 §7.3): CommonButton size sm, with a tooltip naming the action and its shortcut.
defineProps<{
  label: string;
  icon?: Component;
  commandId?: string;
  disabled?: boolean;
  /** Why the button is disabled, shown in the tooltip instead of the shortcut. */
  disabledReason?: string | null;
  pressed?: boolean;
}>();
defineEmits<{ click: [] }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <!-- A disabled button gets no pointer events: the wrapper keeps the tooltip reachable. -->
      <span class="inline-flex" :tabindex="disabled && disabledReason ? 0 : undefined">
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled="disabled"
          :aria-label="label"
          :aria-pressed="pressed === undefined ? undefined : pressed"
          v-bind="$attrs"
          @click="$emit('click')"
        >
          <component :is="icon" v-if="icon" class="size-4" />
          <span class="hidden lg:inline">{{ label }}</span>
        </CommonButton>
      </span>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2">
      <span>{{ disabled && disabledReason ? disabledReason : label }}</span>
      <ShortcutHint v-if="commandId && !(disabled && disabledReason)" :command-id="commandId" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>
