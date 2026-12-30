<script setup lang="ts">
import { isSuiteError, type TabState } from '@suite/contracts';
import {
  CommonButton,
  CommonContextMenu,
  CommonContextMenuContent,
  CommonContextMenuItem,
  CommonContextMenuSeparator,
  CommonContextMenuTrigger,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { ChevronDown, Pin, X } from '@lucide/vue';
import { useResizeObserver } from '@vueuse/core';
import { computed, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { focusLost } from '#app/shared/focus';
import { menuContributions } from '#app/services/menu';
import { allowDrop, dragging, endDrag, startDrag } from '../split/drag';
import { paneById } from '../split/model';
import type { MenuContext } from '../types';
import { useShellInternal } from '../use-shell';
import { titleOf as tabTitle, titleIsName } from './title';

// One pane's tab strip (WP 0.4 item 10, spec 03 §9: a WAI-ARIA tablist; WP 5.14: one per pane). Drag to reorder, or
// onto another pane's strip to move (before the tab dropped on, or after the last); middle-click to close. The active pane's front tab has a 2 px selection-bar underline (design-language design §3
// item 3); another pane's front tab stays selected in its own tablist, without one. A tab type's `status` puts a dot
// in place of the close button until hovered, a close button on the front tab and on hover only (the calm-UI pass,
// 2026-12-29: one × per strip, not one per tab), "modified" in the tab's name and its description in the tooltip (a tab
// without one says its whole name there, as a long name is cut in the strip: UI hunt 4, #14); other
// features add `tabContext` entries to the tab's menu (database 1.x §6.1, WP 10.4).
const props = defineProps<{ paneId: string; number: number; count: number }>();
const shell = useShellInternal();
const { t } = useI18n();

const pane = computed(() => {
  const layout = shell.workspace.activeBucket?.groups;
  return layout ? paneById(layout, props.paneId) : null;
});
/** This pane's tabs, in strip order. */
const tabs = computed<TabState[]>(() =>
  (pane.value?.tabIds ?? []).flatMap((id) => shell.workspace.tabs.find((tab) => tab.id === id) ?? []),
);
const frontId = computed(() => pane.value?.activeTabId ?? null);
const paneActive = computed(() => shell.workspace.activePane?.id === props.paneId);

const titleOf = (tab: TabState): string => tabTitle(shell.registry, tab);
const iconOf = (tab: TabState) => shell.registry.tabTypes.get(tab.type)?.icon ?? null;

/** Each tab's status, read once per change (tab types compute it from the payload). */
const statuses = computed(
  () =>
    new Map(tabs.value.map((tab) => [tab.id, shell.registry.tabTypes.get(tab.type)?.status?.(tab) ?? null])),
);
const modified = (tab: TabState): boolean => statuses.value.get(tab.id)?.modified === true;

/** The tab elements, for arrow-key focus without a selector built from a stored id. */
const elements = new Map<string, HTMLElement>();
const remember = (tabId: string, element: unknown): void => {
  if (element instanceof HTMLElement) elements.set(tabId, element);
  else elements.delete(tabId);
};

// UI hunt 3 (#3): closing the tab that had focus, or whose content had it (⌘W, ×, its menu), left focus on the body.
// When a tab leaves this pane while focus was in the pane and nothing in it keeps focus, focus moves to the tab that
// comes to the front, or to the pane's content when none is left.
const strip = useTemplateRef<HTMLElement>('strip');
const tabIds = computed(() => tabs.value.map((tab) => tab.id));
let focusWasHere = false;
watch(
  tabIds,
  () => {
    focusWasHere = strip.value?.closest('[data-pane-id]')?.contains(document.activeElement) ?? false;
  },
  { flush: 'pre' },
);
watch(
  tabIds,
  (now, before) => {
    const paneElement = strip.value?.closest('[data-pane-id]');
    // Only a closed tab: one moved to another pane is still open, and the move puts focus on it there.
    const closed = before.some(
      (id) => !now.includes(id) && !shell.workspace.tabs.some((tab) => tab.id === id),
    );
    if (!focusWasHere || !paneElement || !closed) return;
    if (!focusLost() && paneElement.contains(document.activeElement)) return;
    void shell.paneUi.focus(props.paneId, 'tab');
  },
  { flush: 'post' },
);
// UI hunt 4 (#2): the tablist scrolls sideways, but nothing brought the front tab into it, so a table opened past the
// strip's end, or ⌘T's new query, stayed out of sight. When a tab comes to the front (opened or activated), the strip
// scrolls just enough to show it whole. It sets the tablist's own scrollLeft: scrollIntoView would also scroll the
// clipped panels around it.
const tablist = useTemplateRef<HTMLElement>('tablist');
function revealFront(): void {
  const list = tablist.value;
  const tab = frontId.value === null ? undefined : elements.get(frontId.value);
  if (!list || !tab) return;
  const [box, view] = [tab.getBoundingClientRect(), list.getBoundingClientRect()];
  if (box.left < view.left) list.scrollLeft -= view.left - box.left;
  else if (box.right > view.right) list.scrollLeft += Math.min(box.right - view.right, box.left - view.left);
}
watch(frontId, revealFront, { flush: 'post' });
onMounted(revealFront);
// Calm-UI pass (2026-12-30): an end of the strip with tabs scrolled past it fades out, so a tab cut by the edge reads as
// "more this way", not as clipped. Tabs keep their names whole (shrinking them left "or…" and squeezed icons).
const scrolledPast = shallowRef({ start: false, end: false, rtl: false });
function measureEnds(): void {
  const list = tablist.value;
  if (!list) return;
  // Right to left, scrollLeft runs from 0 down to negative numbers: the distance from the start is its size.
  const rtl = getComputedStyle(list).direction === 'rtl';
  const offset = Math.abs(list.scrollLeft);
  const next = { start: offset > 1, end: list.scrollWidth - list.clientWidth - offset > 1, rtl };
  const now = scrolledPast.value;
  if (next.start !== now.start || next.end !== now.end || next.rtl !== now.rtl) scrolledPast.value = next;
}
useResizeObserver(tablist, measureEnds);
watch(() => tabs.value.length, measureEnds, { flush: 'post' });
/** A mask that fades each end tabs are scrolled past; none while every tab shows. */
const fadeMask = computed(() => {
  const { start, end, rtl } = scrolledPast.value;
  if (!start && !end) return undefined;
  // A mask reads only alpha: any opaque token shows the tabs, transparent hides them.
  const from = start ? 'transparent, var(--foreground) 48px' : 'var(--foreground)';
  const to = end ? 'var(--foreground) calc(100% - 48px), transparent' : 'var(--foreground)';
  return { maskImage: `linear-gradient(to ${rtl ? 'left' : 'right'}, ${from}, ${to})` };
});
/** Work started from the strip can throw (canClose, onClose, a menu command): show it as a toast instead. */
function reporting(work: Promise<unknown>, title: string): void {
  void work.catch((error: unknown) =>
    shell.toasts.show({
      kind: 'error',
      title,
      reason:
        isSuiteError(error) || error instanceof Error
          ? errorText(error, shell.featureContext.i18n)
          : String(error),
    }),
  );
}

const closing = (work: Promise<unknown>): void => reporting(work, t('shell.tabs.closeFailed'));

/** Runs a pane command (WP 5.14) from a menu, for a tab when given. */
function paneCommand(id: string, tabId?: string): void {
  const label = t(shell.commands.get(id)?.title ?? id);
  reporting(
    shell.commands.run(id, tabId === undefined ? undefined : { tabId }, 'menu'),
    t('shell.tabs.menuFailed', { action: label }),
  );
}

/** The pane commands a tab's menu offers: splits, and moves while there is another pane. */
const tabPaneCommands = computed(() => [
  'app.splitRight',
  'app.splitDown',
  ...(props.count > 1 ? ['app.moveTabToNextPane', 'app.moveTabToPreviousPane'] : []),
]);
/**
 * Why a pane command is off, for its menu item (UI clarity, pass 2); null while it's on. Splits and moves act on a tab,
 * and the menus offer moves and Close pane only while there is another pane, so a missing tab is the one reason.
 */
const paneCommandBlocked = (id: string): string | null =>
  shell.commands.enabled(id) ? null : t('shell.tabs.needsTab');

const MENU_KEY: Record<string, string> = {
  'app.splitRight': 'splitRight',
  'app.splitDown': 'splitDown',
  'app.moveTabToNextPane': 'moveNext',
  'app.moveTabToPreviousPane': 'movePrevious',
  'app.closePane': 'closePane',
};

interface TabMenuEntry {
  key: string;
  command: string;
  label: string;
  /** A separator goes before it: the first entry, and each new group. */
  separated: boolean;
  run(): void;
}

/** Other features' `tabContext` entries for a tab, run with `target: { tabId, connectionId }`. */
function tabMenu(tab: TabState): TabMenuEntry[] {
  const context: MenuContext = {
    ...shell.context.view,
    target: { tabId: tab.id, ...(tab.connectionId === null ? {} : { connectionId: tab.connectionId }) },
  };
  let group: string | undefined;
  return menuContributions(shell.registry.menus, shell.commands, 'tabContext', context).map((m, index) => {
    const label = t(m.title ?? shell.commands.get(m.command)?.title ?? m.command);
    const separated = (m.group ?? '') !== group;
    group = m.group ?? '';
    return {
      key: `${index}:${m.command}`,
      command: m.command,
      label,
      separated,
      run: () =>
        reporting(
          shell.commands.run(m.command, m.args?.(context), 'menu'),
          t('shell.tabs.menuFailed', { action: label }),
        ),
    };
  });
}

/** A tab dropped on one of this strip's tabs goes before it (or, from this strip, where it lands); on the rest, last. */
function onDrop(event: DragEvent, target: TabState | null): void {
  const drag = dragging.value;
  if (!allowDrop(event) || !drag) return;
  endDrag();
  if (drag.tabId === target?.id) return;
  const index = target ? tabs.value.findIndex((tab) => tab.id === target.id) : undefined;
  shell.tabs.moveToPane(drag.tabId, props.paneId, index);
}

function onKeydown(event: KeyboardEvent, index: number): void {
  // Shift+F10 and the context-menu key open the tab's menu, as a right-click does (WP 3.6, A11Y-13).
  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const box = element.getBoundingClientRect();
    element.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 8,
        clientY: box.bottom,
      }),
    );
    return;
  }
  const list = tabs.value;
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = list[(index + step + list.length) % list.length];
  if (next) {
    shell.tabs.activate(next.id);
    elements.get(next.id)?.focus();
  }
}
</script>

<template>
  <!-- The strip's bottom line is an inset shadow, so the active tab's underline covers it without overflowing. -->
  <div
    ref="strip"
    class="flex h-[40px] shrink-0 items-end px-2.5 shadow-[inset_0_-1px_0_var(--border)]"
    data-testid="shell.tabs"
    @dragover="allowDrop"
    @drop="onDrop($event, null)"
  >
    <div
      ref="tablist"
      role="tablist"
      :aria-label="count > 1 ? t('shell.split.tabsIn', { n: number }) : t('shell.tabs.label')"
      class="flex min-w-0 flex-1 items-end overflow-x-auto"
      :style="fadeMask"
      :data-scrolled-past="scrolledPast.start || scrolledPast.end ? '' : undefined"
      @scroll.passive="measureEnds"
    >
      <CommonContextMenu v-for="(tab, index) in tabs" :key="tab.id">
        <CommonContextMenuTrigger as-child>
          <div
            :ref="(el) => remember(tab.id, el)"
            role="tab"
            :aria-selected="tab.id === frontId"
            :tabindex="tab.id === frontId ? 0 : -1"
            :data-tab-id="tab.id"
            :data-testid="`shell.tab.${tab.id}`"
            :aria-label="modified(tab) ? t('shell.tabs.modified', { title: titleOf(tab) }) : undefined"
            :title="statuses.get(tab.id)?.description ?? titleOf(tab)"
            draggable="true"
            class="group relative flex h-[40px] max-w-72 shrink-0 cursor-default items-center gap-[7px] px-3 text-sm transition-colors duration-[var(--suite-motion-medium)] select-none"
            :class="tab.id === frontId ? 'text-text font-medium' : 'text-text-2 hover:text-text'"
            @click="shell.tabs.activate(tab.id)"
            @auxclick.prevent="(e: MouseEvent) => e.button === 1 && closing(shell.tabs.close(tab.id))"
            @keydown="(e: KeyboardEvent) => onKeydown(e, index)"
            @dragstart="startDrag($event, tab.id, paneId)"
            @dragend="endDrag()"
            @dragover.stop="allowDrop"
            @drop.stop="onDrop($event, tab)"
          >
            <Pin
              v-if="tab.pinned"
              class="size-3"
              :class="{ 'text-accent-strong': tab.id === frontId }"
              :data-testid="`shell.tab.${tab.id}.pinned`"
            />
            <component
              :is="iconOf(tab)"
              v-else-if="iconOf(tab)"
              class="size-[13px]"
              :class="{ 'text-accent-strong': tab.id === frontId }"
            />
            <span class="truncate" :translate="titleIsName(shell.registry, tab) ? 'no' : undefined">{{
              titleOf(tab)
            }}</span>
            <!-- The modified dot; the tab's aria-label says "modified" to screen readers. -->
            <span
              v-if="modified(tab)"
              aria-hidden="true"
              class="inline-flex size-5 items-center justify-center"
              :class="{ 'group-hover:hidden': !tab.pinned }"
              :data-testid="`shell.tab.${tab.id}.modified`"
            >
              <span class="bg-text-2 size-2 rounded-full" />
            </span>
            <!-- For the mouse only: a button inside a tab is a nested control (WP 3.6, A11Y-4). The keyboard
                 closes the tab with Mod+W or its context menu. -->
            <span
              v-if="!tab.pinned"
              aria-hidden="true"
              class="hover:bg-surface-3 size-5 items-center justify-center rounded-sm group-hover:opacity-100"
              :class="[
                modified(tab) ? 'hidden group-hover:inline-flex' : 'inline-flex',
                tab.id === frontId ? 'opacity-60' : 'opacity-0',
              ]"
              :title="t('shell.tabs.closeTip', { title: titleOf(tab) })"
              :data-testid="`shell.tab.${tab.id}.close`"
              @click.stop="closing(shell.tabs.close(tab.id))"
            >
              <X class="size-3" />
            </span>
            <!-- Only the active pane's front tab: the one commands act on. -->
            <span
              v-if="tab.id === frontId && paneActive"
              class="bg-selection-bar absolute inset-x-[10px] bottom-0 h-[2px] rounded-[2px]"
              aria-hidden="true"
              data-testid="shell.tab.underline"
            />
          </div>
        </CommonContextMenuTrigger>
        <CommonContextMenuContent>
          <CommonContextMenuItem
            :data-testid="`shell.tab.${tab.id}.menu.close`"
            @select="closing(shell.tabs.close(tab.id))"
            >{{ t('shell.tabs.close') }}</CommonContextMenuItem
          >
          <CommonContextMenuItem
            :data-testid="`shell.tab.${tab.id}.menu.closeOthers`"
            @select="closing(shell.tabs.closeOthers(tab.id))"
            >{{ t('shell.tabs.closeOthers') }}</CommonContextMenuItem
          >
          <CommonContextMenuItem
            :data-testid="`shell.tab.${tab.id}.menu.closeToRight`"
            @select="closing(shell.tabs.closeToRight(tab.id))"
            >{{ t('shell.tabs.closeToRight') }}</CommonContextMenuItem
          >
          <CommonContextMenuSeparator />
          <CommonContextMenuItem
            v-for="id in tabPaneCommands"
            :key="id"
            :disabled="paneCommandBlocked(id) !== null"
            :data-testid="`shell.tab.${tab.id}.menu.${MENU_KEY[id]}`"
            @select="paneCommand(id, tab.id)"
            >{{ t(shell.commands.get(id)?.title ?? id) }}
            <span
              v-if="paneCommandBlocked(id)"
              class="text-text-3 ms-auto ps-4 text-xs"
              :data-testid="`shell.tab.${tab.id}.menu.${MENU_KEY[id]}.blocked`"
              >{{ paneCommandBlocked(id) }}</span
            ></CommonContextMenuItem
          >
          <template v-for="entry in tabMenu(tab)" :key="entry.key">
            <CommonContextMenuSeparator v-if="entry.separated" />
            <CommonContextMenuItem
              :data-testid="`shell.tab.${tab.id}.menu.${entry.command}`"
              @select="entry.run()"
              >{{ entry.label }}</CommonContextMenuItem
            >
          </template>
          <CommonContextMenuSeparator />
          <CommonContextMenuItem
            :data-testid="`shell.tab.${tab.id}.menu.pin`"
            @select="shell.tabs.update(tab.id, { pinned: !tab.pinned })"
          >
            {{ tab.pinned ? t('shell.tabs.unpin') : t('shell.tabs.pin') }}
          </CommonContextMenuItem>
        </CommonContextMenuContent>
      </CommonContextMenu>
    </div>
    <slot name="end" />
    <CommonDropdownMenu v-if="tabs.length > 0 || count > 1">
      <CommonTooltipProvider :delay-duration="400">
        <CommonTooltip>
          <CommonDropdownMenuTrigger as-child>
            <CommonTooltipTrigger as-child>
              <CommonButton
                size="icon-sm"
                variant="ghost"
                class="text-text-3 mb-[5px]"
                :aria-label="t('shell.tabs.more')"
                data-testid="shell.tabs.overflow"
              >
                <ChevronDown class="size-4" />
              </CommonButton>
            </CommonTooltipTrigger>
          </CommonDropdownMenuTrigger>
          <CommonTooltipContent data-testid="shell.tabs.overflow.tooltip">{{
            t('shell.tabs.moreTip')
          }}</CommonTooltipContent>
        </CommonTooltip>
      </CommonTooltipProvider>
      <CommonDropdownMenuContent align="end">
        <CommonDropdownMenuItem
          v-for="tab in tabs"
          :key="tab.id"
          :data-testid="`shell.tabs.overflow.${tab.id}`"
          @select="shell.tabs.activate(tab.id)"
        >
          {{ titleOf(tab) }}
        </CommonDropdownMenuItem>
        <CommonDropdownMenuSeparator v-if="tabs.length > 0" />
        <CommonDropdownMenuItem
          v-for="id in ['app.splitRight', 'app.splitDown', ...(count > 1 ? ['app.closePane'] : [])]"
          :key="id"
          :disabled="paneCommandBlocked(id) !== null"
          :data-testid="`shell.tabs.overflow.${MENU_KEY[id]}`"
          @select="paneCommand(id)"
          >{{ t(shell.commands.get(id)?.title ?? id) }}
          <span
            v-if="paneCommandBlocked(id)"
            class="text-text-3 ms-auto ps-4 text-xs"
            :data-testid="`shell.tabs.overflow.${MENU_KEY[id]}.blocked`"
            >{{ paneCommandBlocked(id) }}</span
          ></CommonDropdownMenuItem
        >
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
  </div>
</template>
