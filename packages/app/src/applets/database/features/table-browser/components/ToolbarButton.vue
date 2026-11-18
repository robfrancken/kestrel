<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { computed, type Component } from 'vue';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

// A toolbar button (spec 03 §7.3): CommonButton size sm, with a tooltip naming the action and its shortcut. Disabled
// with a reason, it stays focusable and announces the reason (CommonButton's disabledReason), outside the label's
// tooltip, which would otherwise show as a second one.
const props = defineProps<{
  label: string;
  icon?: Component;
  commandId?: string;
  disabled?: boolean;
  /** Why the button is disabled, shown in its own tooltip and announced. */
  disabledReason?: string | null;
  pressed?: boolean;
}>();
defineEmits<{ click: [] }>();
defineOptions({ inheritAttrs: false });
const reason = computed(() => (props.disabled && props.disabledReason ? props.disabledReason : null));
</script>

<template>
  <CommonButton
    v-if="reason"
    size="icon-sm"
    variant="ghost"
    class="size-[30px]"
    :disabled-reason="reason"
    :aria-label="label"
    :aria-pressed="pressed === undefined ? undefined : pressed"
    v-bind="$attrs"
  >
    <component :is="icon" v-if="icon" class="size-4" />
  </CommonButton>
  <CommonTooltip v-else>
    <CommonTooltipTrigger as-child>
      <CommonButton
        size="icon-sm"
        variant="ghost"
        class="size-[30px]"
        :disabled="disabled"
        :aria-label="label"
        :aria-pressed="pressed === undefined ? undefined : pressed"
        v-bind="$attrs"
        @click="$emit('click')"
      >
        <component :is="icon" v-if="icon" class="size-4" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2">
      <span>{{ label }}</span>
      <ShortcutHint v-if="commandId" :command-id="commandId" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>
