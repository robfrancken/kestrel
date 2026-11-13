<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): how every page starts. On the left, an optional `lead` (v2: the page's icon
// tile), then where you are (the `breadcrumb` slot, when nested), the title (the `title` prop or slot) and one line of
// status in words (the `status` slot, usually a CommonStatusLine). On the right, the actions (the `actions` slot: one main CommonButton, whose default
// variant takes the theme's primary) and a ··· menu of the secondary ones (the `menu` slot: CommonDropdownMenuItems).
// At narrow widths the actions wrap under the title. `menuLabel` names the ··· button for screen readers: ui-kit has
// no locale files, so every consumer passes its own localized text.
import { MoreHorizontal } from '@lucide/vue';
import { useAttrs } from 'vue';

import { CommonButton } from '../button';
import { childTestId } from '../child-test-id';
import { CommonDropdownMenu, CommonDropdownMenuContent, CommonDropdownMenuTrigger } from '../dropdown-menu';

defineOptions({ inheritAttrs: false });
const { title, menuLabel } = defineProps<{ title?: string; menuLabel: string }>();
const attrs = useAttrs();
</script>

<template>
  <header
    data-slot="page-header"
    class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3"
    v-bind="attrs"
  >
    <div class="flex min-w-64 flex-1 items-start gap-3.5">
      <div v-if="$slots.lead" data-slot="page-header-lead" class="shrink-0"><slot name="lead" /></div>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div v-if="$slots.breadcrumb" data-slot="page-header-breadcrumb" class="text-text-2 text-xs">
          <slot name="breadcrumb" />
        </div>
        <h1
          class="text-text text-[calc(var(--suite-ui-font-size)*26/14)] leading-tight font-semibold tracking-tight"
        >
          <slot name="title">{{ title }}</slot>
        </h1>
        <div v-if="$slots.status" data-slot="page-header-status"><slot name="status" /></div>
      </div>
    </div>
    <div v-if="$slots.actions || $slots.menu" data-slot="page-header-actions" class="flex items-center gap-2">
      <slot name="actions" />
      <CommonDropdownMenu v-if="$slots.menu">
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            size="icon-sm"
            :aria-label="menuLabel"
            :data-testid="childTestId(attrs, 'more')"
          >
            <MoreHorizontal aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end"><slot name="menu" /></CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
  </header>
</template>
