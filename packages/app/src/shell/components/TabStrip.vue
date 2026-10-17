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
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { ChevronDown, Pin, X } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { menuContributions } from '#app/services/menu';
import type { MenuContext } from '../types';
import { useShellInternal } from '../use-shell';

// The tab strip (WP 0.4 item 10, spec 03 §9: a WAI-ARIA tablist). Drag to reorder, middle-click to close. The active
// tab has a 2 px selection-bar underline (design-language design §3 item 3). A tab type's `status` puts a dot in
// place of the close button until hovered, "modified" in the tab's name and its description in the tooltip; other
// features add `tabContext` entries to the tab's menu (database 1.x §6.1, WP 10.4).
const shell = useShellInternal();
const { t } = useI18n();
const dragging = shallowRef<string | null>(null);

const titleOf = (tab: TabState): string => shell.registry.tabTypes.get(tab.type)?.title(tab) ?? tab.title;
const iconOf = (tab: TabState) => shell.registry.tabTypes.get(tab.type)?.icon ?? null;

/** Each tab's status, read once per change (tab types compute it from the payload). */
const statuses = computed(
  () =>
    new Map(
      shell.workspace.tabs.map((tab) => [
        tab.id,
        shell.registry.tabTypes.get(tab.type)?.status?.(tab) ?? null,
      ]),
    ),
);
const modified = (tab: TabState): boolean => statuses.value.get(tab.id)?.modified === true;

/** Work started from the strip can throw (canClose, onClose, a menu command): show it as a toast instead. */
function reporting(work: Promise<unknown>, title: string): void {
  void work.catch((error: unknown) =>
    shell.toasts.show({
      kind: 'error',
      title,
      description: isSuiteError(error) || error instanceof Error ? error.message : String(error),
    }),
  );
}

const closing = (work: Promise<unknown>): void => reporting(work, t('shell.tabs.closeFailed'));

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

function onDrop(target: TabState): void {
  const id = dragging.value;
  dragging.value = null;
  if (id === null || id === target.id) return;
  shell.tabs.move(
    id,
    shell.workspace.tabs.findIndex((tab) => tab.id === target.id),
  );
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
  const tabs = shell.workspace.tabs;
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = tabs[(index + step + tabs.length) % tabs.length];
  if (next) {
    shell.tabs.activate(next.id);
    document.querySelector<HTMLElement>(`[data-tab-id="${next.id}"]`)?.focus();
  }
}
</script>

<template>
  <!-- The strip's bottom line is an inset shadow, so the active tab's underline covers it without overflowing. -->
  <div
    class="flex h-[40px] shrink-0 items-end px-2.5 shadow-[inset_0_-1px_0_var(--border)]"
    data-testid="shell.tabs"
  >
    <div
      role="tablist"
      :aria-label="t('shell.tabs.label')"
      class="flex min-w-0 flex-1 items-end overflow-x-auto"
    >
      <CommonContextMenu v-for="(tab, index) in shell.workspace.tabs" :key="tab.id">
        <CommonContextMenuTrigger as-child>
          <div
            role="tab"
            :aria-selected="tab.id === shell.workspace.activeTab?.id"
            :tabindex="tab.id === shell.workspace.activeTab?.id ? 0 : -1"
            :data-tab-id="tab.id"
            :data-testid="`shell.tab.${tab.id}`"
            :aria-label="modified(tab) ? t('shell.tabs.modified', { title: titleOf(tab) }) : undefined"
            :title="statuses.get(tab.id)?.description"
            draggable="true"
            class="group relative flex h-[40px] max-w-56 shrink-0 cursor-default items-center gap-[7px] px-3 text-sm transition-colors duration-[var(--suite-motion-medium)] select-none"
            :class="
              tab.id === shell.workspace.activeTab?.id
                ? 'text-text font-medium'
                : 'text-text-2 hover:text-text'
            "
            @click="shell.tabs.activate(tab.id)"
            @auxclick.prevent="(e: MouseEvent) => e.button === 1 && closing(shell.tabs.close(tab.id))"
            @keydown="(e: KeyboardEvent) => onKeydown(e, index)"
            @dragstart="dragging = tab.id"
            @dragover.prevent
            @drop.prevent="onDrop(tab)"
          >
            <Pin
              v-if="tab.pinned"
              class="size-3"
              :class="{ 'text-accent-strong': tab.id === shell.workspace.activeTab?.id }"
              :data-testid="`shell.tab.${tab.id}.pinned`"
            />
            <component
              :is="iconOf(tab)"
              v-else-if="iconOf(tab)"
              class="size-[13px]"
              :class="{ 'text-accent-strong': tab.id === shell.workspace.activeTab?.id }"
            />
            <span class="truncate">{{ titleOf(tab) }}</span>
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
              class="hover:bg-surface-3 size-5 items-center justify-center rounded-sm opacity-60 group-hover:opacity-100"
              :class="modified(tab) ? 'hidden group-hover:inline-flex' : 'inline-flex'"
              :title="t('shell.tabs.close')"
              :data-testid="`shell.tab.${tab.id}.close`"
              @click.stop="closing(shell.tabs.close(tab.id))"
            >
              <X class="size-3" />
            </span>
            <span
              v-if="tab.id === shell.workspace.activeTab?.id"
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
    <CommonDropdownMenu v-if="shell.workspace.tabs.length > 0">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          size="icon-sm"
          variant="ghost"
          class="text-text-3 mb-[5px]"
          :aria-label="t('shell.tabs.more')"
          data-testid="shell.tabs.overflow"
        >
          <ChevronDown class="size-4" />
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="end">
        <CommonDropdownMenuItem
          v-for="tab in shell.workspace.tabs"
          :key="tab.id"
          :data-testid="`shell.tabs.overflow.${tab.id}`"
          @select="shell.tabs.activate(tab.id)"
        >
          {{ titleOf(tab) }}
        </CommonDropdownMenuItem>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
  </div>
</template>
