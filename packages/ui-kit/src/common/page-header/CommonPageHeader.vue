<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): how every page starts. On the left, an optional `lead` (v2: the page's icon
// tile), then where you are (the `breadcrumb` slot, when nested), the title (the `title` prop or slot) and one line of
// status in words (the `status` slot, usually a CommonStatusLine). On the right, the actions (the `actions` slot: one main CommonButton, whose default
// variant takes the theme's primary) and a ··· menu of the secondary ones (the `menu` slot: CommonDropdownMenuItems).
// The ··· sits just before the last action, the main one, after any other ("Stop ··· Open"; boards ComRun, ComResults
// and OutSite), in the reading order too.
// At narrow widths the actions wrap under the title. `menuLabel` names the ··· button for screen readers: ui-kit has
// no locale files, so every consumer passes its own localized text.
// `size="tab"` is a tab's header inside a workspace (a table, a query, a scratchpad): the tab strip and the breadcrumb
// already say where you are, so its title is a step down from a page's (calm-UI pass, 2026-12-29).
import { MoreHorizontal } from '@lucide/vue';
import { Comment, Fragment, useAttrs, useSlots, type VNode } from 'vue';

import { CommonButton } from '../button';
import { childTestId } from '../child-test-id';
import { CommonDropdownMenu, CommonDropdownMenuContent, CommonDropdownMenuTrigger } from '../dropdown-menu';

defineOptions({ inheritAttrs: false });
const {
  title,
  menuLabel,
  size = 'page',
} = defineProps<{ title?: string; menuLabel: string; size?: 'page' | 'tab' }>();
const attrs = useAttrs();
const slots = useSlots();

/** Where the ··· menu goes among the actions. */
const MENU = Symbol('menu');
/** The slot's nodes, flat (a v-for renders a fragment) and without the comments a false v-if leaves. */
const flat = (nodes: VNode[]): VNode[] =>
  nodes.flatMap((node) =>
    node.type === Fragment ? flat(node.children as VNode[]) : node.type === Comment ? [] : [node],
  );
/** The actions in order, with the menu just before the last one; called while rendering, so it follows the slot. */
function parts(): (VNode | typeof MENU)[] {
  const actions = flat(slots['actions']?.() ?? []);
  if (!slots['menu']) return actions;
  const at = Math.max(actions.length - 1, 0);
  return [...actions.slice(0, at), MENU, ...actions.slice(at)];
}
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
          class="text-text leading-tight font-semibold tracking-tight"
          :class="
            size === 'tab'
              ? 'text-[calc(var(--suite-ui-font-size)*18/14)]'
              : 'text-[calc(var(--suite-ui-font-size)*22/14)]'
          "
        >
          <slot name="title">{{ title }}</slot>
        </h1>
        <div v-if="$slots.status" data-slot="page-header-status"><slot name="status" /></div>
      </div>
    </div>
    <div v-if="$slots.actions || $slots.menu" data-slot="page-header-actions" class="flex items-center gap-2">
      <template v-for="(part, index) in parts()" :key="index">
        <CommonDropdownMenu v-if="part === MENU">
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
        <component :is="part" v-else />
      </template>
    </div>
  </header>
</template>
