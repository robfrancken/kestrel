<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { computed, useAttrs, type Component } from 'vue';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

defineOptions({ inheritAttrs: false });

// A toolbar button with a tooltip that names the action and its shortcut (spec 03 §7.3). `primary` is the toolbar's
// one `default`-variant button: its icon, label and shortcut keycap sit inside a 30 px fill; the rest are outlined
// with labels or ghost icons where space is tight. `hint` adds a line to the tooltip on what the action acts on;
// `disabledReason` says why a disabled button is disabled, in the tooltip and to assistive technology.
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
const attrs = useAttrs();
const reason = computed(() => (props.disabled && props.disabledReason ? props.disabledReason : null));
const reasonTestId = computed(() => {
  const id = attrs['data-testid'];
  return typeof id === 'string' ? `${id}.reason` : undefined;
});
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <!-- A disabled button gets no pointer events: the wrapper keeps the tooltip reachable. -->
      <span class="inline-flex" :tabindex="reason ? 0 : undefined">
        <CommonButton
          :variant="primary ? 'default' : showLabel ? 'outline' : 'ghost'"
          :size="showLabel ? 'sm' : 'icon-sm'"
          :class="primary || showLabel ? 'h-[30px]' : 'size-[30px]'"
          :disabled="disabled"
          :aria-label="label"
          v-bind="$attrs"
          @click="$emit('click')"
        >
          <component :is="icon" class="size-4" aria-hidden="true" />
          <span v-if="showLabel">{{ label }}</span>
          <ShortcutHint v-if="primary" :command-id="commandId" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <span v-if="reason" class="sr-only" :data-testid="reasonTestId">{{ reason }}</span>
      </span>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="grid gap-1">
      <span class="flex items-center gap-2">
        <span>{{ label }}</span>
        <ShortcutHint :command-id="commandId" />
      </span>
      <span v-if="reason" class="opacity-80">{{ reason }}</span>
      <span v-else-if="hint" class="opacity-80">{{ hint }}</span>
    </CommonTooltipContent>
  </CommonTooltip>
</template>
