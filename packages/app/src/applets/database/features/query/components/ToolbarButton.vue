<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

import ShortcutHint from '../../../../../shared/components/ShortcutHint.vue';

defineOptions({ inheritAttrs: false });

// A toolbar button with a tooltip that names the action and its shortcut (spec 03 §7.3).
defineProps<{ label: string; icon: Component; commandId: string; disabled?: boolean; showLabel?: boolean }>();
defineEmits<{ click: [] }>();
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonButton
        variant="ghost"
        :disabled="disabled"
        :aria-label="label"
        v-bind="$attrs"
        @click="$emit('click')"
      >
        <component :is="icon" class="size-4" aria-hidden="true" />
        <span v-if="showLabel">{{ label }}</span>
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2">
      <span>{{ label }}</span>
      <ShortcutHint :command-id="commandId" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>
