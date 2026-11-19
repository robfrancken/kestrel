<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import type { Component } from 'vue';

// One line of the app's sidebar (UI design pass §1.1): its icon (16 px, in the text colour, 10 px before the words) and
// its words on one line (an ellipsis only as a last resort, with the full text in the title); the current one has a
// soft grey fill and, just outside its start edge, the applet rail's 3 px selection bar (design-language design §3):
// the fill alone was all but the sidebar's colour in the light themes (UI hunt 3, #14). Collapsed (a narrow window),
// the same icon alone, with the words in a tooltip and as its accessible name; the `badge` slot marks the icon
// (Notifications' unread dot). Words from brand.json (`name`: an applet's descriptor) are never translated (WP 5.22).
// A popover or menu trigger's attrs land on the button itself, so it anchors there.
defineProps<{
  label: string;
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
const CURRENT = 'relative bg-surface-3 text-text font-medium dark:bg-surface-3';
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
            : 'w-full justify-start gap-[10px] px-2.5 [&_svg:not([class*=size-])]:size-[16px]',
        ]"
        :aria-label="collapsed ? (tooltip ?? label) : undefined"
        :aria-current="current ? 'page' : undefined"
        v-bind="$attrs"
        @click="$emit('select')"
      >
        <span
          v-if="current"
          class="bg-selection-bar pointer-events-none absolute top-1/2 -start-2 h-4 w-[3px] -translate-y-1/2 rounded-full"
          aria-hidden="true"
        />
        <span v-if="collapsed" class="relative flex">
          <component :is="icon" aria-hidden="true" />
          <slot name="badge" />
        </span>
        <template v-else>
          <component :is="icon" class="shrink-0" aria-hidden="true" />
          <span
            class="min-w-0 truncate whitespace-nowrap"
            :title="label"
            :translate="name ? 'no' : undefined"
            >{{ label }}</span
          >
          <slot />
        </template>
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent
      side="right"
      :data-testid="$attrs['data-testid'] ? `${$attrs['data-testid']}.tooltip` : undefined"
      >{{ tooltip ?? label }}</CommonTooltipContent
    >
  </CommonTooltip>
</template>
