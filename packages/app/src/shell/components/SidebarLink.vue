<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

// One line of the app's sidebar (UI design pass §1.1): its name, then what it is for in grey; the current one has a
// soft grey fill. Collapsed (a narrow window), its icon alone, with the name in a tooltip and as its accessible name.
// A `name` (an applet's, from brand.json) is never translated (WP 5.22).
defineProps<{
  label: string;
  descriptor?: string | null;
  icon: Component;
  collapsed: boolean;
  current?: boolean;
  /** Greyer than the others (Search). */
  muted?: boolean;
  name?: boolean;
  /** The tooltip and accessible name while collapsed; default: the label. */
  tooltip?: string;
}>();
defineEmits<{ select: [] }>();
defineOptions({ inheritAttrs: false });

const BASE =
  'h-[34px] min-w-0 gap-2 rounded-[8px] font-normal hover:bg-surface-3 hover:text-text dark:hover:bg-surface-3';
const CURRENT = 'bg-surface-3 text-text font-medium dark:bg-surface-3';
</script>

<template>
  <CommonTooltip :disabled="!collapsed">
    <CommonTooltipTrigger as-child>
      <CommonButton
        variant="ghost"
        :class="[
          BASE,
          current ? CURRENT : muted ? 'text-text-3' : 'text-text-2',
          collapsed
            ? 'size-[38px] self-center p-0 [&_svg:not([class*=size-])]:size-[18px]'
            : 'w-full justify-start px-2.5',
        ]"
        :aria-label="collapsed ? (tooltip ?? label) : undefined"
        :aria-current="current ? 'page' : undefined"
        v-bind="$attrs"
        @click="$emit('select')"
      >
        <component :is="icon" v-if="collapsed" aria-hidden="true" />
        <template v-else>
          <span class="truncate" :translate="name ? 'no' : undefined">{{ label }}</span>
          <span
            v-if="descriptor"
            class="text-text-3 min-w-0 truncate font-normal"
            :translate="name ? 'no' : undefined"
            >{{ descriptor }}</span
          >
          <slot />
        </template>
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent side="right">{{ tooltip ?? label }}</CommonTooltipContent>
  </CommonTooltip>
</template>
