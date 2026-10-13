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
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';

// The tab strip (WP 0.4 item 10, spec 03 §9: a WAI-ARIA tablist). Drag to reorder, middle-click to close.
const shell = useShellInternal();
const { t } = useI18n();
const dragging = shallowRef<string | null>(null);

const titleOf = (tab: TabState): string => shell.registry.tabTypes.get(tab.type)?.title(tab) ?? tab.title;
const iconOf = (tab: TabState) => shell.registry.tabTypes.get(tab.type)?.icon ?? null;

/** A tab's canClose or onClose can throw: show it as a toast instead of leaving an unhandled rejection. */
function closing(work: Promise<unknown>): void {
  void work.catch((error: unknown) =>
    shell.toasts.show({
      kind: 'error',
      title: t('shell.tabs.closeFailed'),
      description: isSuiteError(error) || error instanceof Error ? error.message : String(error),
    }),
  );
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
  <div class="bg-muted/30 flex h-9 shrink-0 items-end border-b" data-testid="shell.tabs">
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
            draggable="true"
            class="group flex h-8 max-w-56 shrink-0 cursor-default items-center gap-1.5 border-r px-3 text-xs select-none"
            :class="
              tab.id === shell.workspace.activeTab?.id
                ? 'bg-background text-foreground border-b-2 border-b-[var(--accent-window,var(--primary))]'
                : 'text-muted-foreground hover:bg-background/60'
            "
            @click="shell.tabs.activate(tab.id)"
            @auxclick.prevent="(e: MouseEvent) => e.button === 1 && closing(shell.tabs.close(tab.id))"
            @keydown="(e: KeyboardEvent) => onKeydown(e, index)"
            @dragstart="dragging = tab.id"
            @dragover.prevent
            @drop.prevent="onDrop(tab)"
          >
            <Pin v-if="tab.pinned" class="size-3" :data-testid="`shell.tab.${tab.id}.pinned`" />
            <component :is="iconOf(tab)" v-else-if="iconOf(tab)" class="size-3.5" />
            <span class="truncate">{{ titleOf(tab) }}</span>
            <!-- For the mouse only: a button inside a tab is a nested control (WP 3.6, A11Y-4). The keyboard
                 closes the tab with Mod+W or its context menu. -->
            <span
              v-if="!tab.pinned"
              aria-hidden="true"
              class="hover:bg-accent inline-flex size-5 items-center justify-center rounded-sm opacity-60 group-hover:opacity-100"
              :title="t('shell.tabs.close')"
              :data-testid="`shell.tab.${tab.id}.close`"
              @click.stop="closing(shell.tabs.close(tab.id))"
            >
              <X class="size-3" />
            </span>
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
