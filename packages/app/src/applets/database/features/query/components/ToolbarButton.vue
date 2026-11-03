<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { computed, type Component } from 'vue';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

defineOptions({ inheritAttrs: false });

// A toolbar button with a tooltip that names the action and its shortcut (spec 03 §7.3). `primary` is the toolbar's
// one `default`-variant button: its icon, label and shortcut keycap sit inside a 30 px fill; the rest are outlined
// with labels or ghost icons where space is tight. `hint` adds a line to the tooltip on what the action acts on;
// `disabledReason` says why a disabled button is disabled. With one, the button stays focusable and announces it
// (CommonButton's disabledReason), outside the label's tooltip, which would otherwise show as a second one.
const props = defineProps<{
  label: string;
  hint?: string;
  icon: Component;
  commandId: string;
  disabled?: boolean;
  disabledReason?: string | null;
  showLabel?: boolean;
  primary?: boolean;
}>();
defineEmits<{ click: [] }>();
const reason = computed(() => (props.disabled && props.disabledReason ? props.disabledReason : null));
const variant = computed(() => (props.primary ? 'default' : props.showLabel ? 'outline' : 'ghost'));
const size = computed(() => (props.showLabel ? 'sm' : 'icon-sm'));
const box = computed(() => (props.primary || props.showLabel ? 'h-[30px]' : 'size-[30px]'));
</script>

<template>
  <CommonButton
    v-if="reason"
    :variant="variant"
    :size="size"
    :class="box"
    :disabled-reason="reason"
    :aria-label="label"
    v-bind="$attrs"
  >
    <component :is="icon" class="size-4" aria-hidden="true" />
    <span v-if="showLabel">{{ label }}</span>
    <ShortcutHint v-if="primary" :command-id="commandId" class="ml-1" aria-hidden="true" />
  </CommonButton>
  <CommonTooltip v-else>
    <CommonTooltipTrigger as-child>
      <CommonButton
        :variant="variant"
        :size="size"
        :class="box"
        :disabled="disabled"
        :aria-label="label"
        v-bind="$attrs"
        @click="$emit('click')"
      >
        <component :is="icon" class="size-4" aria-hidden="true" />
        <span v-if="showLabel">{{ label }}</span>
        <ShortcutHint v-if="primary" :command-id="commandId" class="ml-1" aria-hidden="true" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="grid gap-1">
      <span class="flex items-center gap-2">
        <span>{{ label }}</span>
        <ShortcutHint :command-id="commandId" />
      </span>
      <span v-if="hint" class="opacity-80">{{ hint }}</span>
    </CommonTooltipContent>
  </CommonTooltip>
</template>
