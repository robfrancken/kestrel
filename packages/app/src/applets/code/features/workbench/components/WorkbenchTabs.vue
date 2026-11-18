<script setup lang="ts">
import { FileCode, History, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useWorkbenchTabsStore, type RunViewTab, type WorkbenchTab } from '../stores/tabs';
import { useWorkbenchUiStore } from '../stores/ui';

// The workbench's tab strip (spec 03 §9: a WAI-ARIA tablist), in the shell's look: a 2 px selection-bar underline under
// the active tab. Close with the ×, a middle click or ⌘W. Scratchpads first, then the stored runs shown read-only.
const { t } = useI18n();
const shell = useShell();
const tabs = useWorkbenchTabsStore();
const ui = useWorkbenchUiStore();
// While Past runs fills the pane, no tab is selected; the active one keeps the keyboard's stop. A long title truncates,
// whole in its title (the hunt of 2026-11-18).
const selectedId = computed(() => (ui.pastRuns ? null : tabs.activeId));

type Tab = WorkbenchTab | RunViewTab;

function close(tab: Tab): void {
  void shell.commands.execute('code.closeTab', { tabId: tab.id }).catch(() => undefined);
}

function activate(tab: Tab): void {
  ui.pastRuns = false;
  void tabs.activate(tab.id);
}

/** Arrow keys move between tabs. */
function onKeydown(event: KeyboardEvent, index: number): void {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const list = tabs.strip;
  const next = list[(index + step + list.length) % list.length];
  if (!next) return;
  void tabs.activate(next.id);
  (event.currentTarget as HTMLElement).parentElement
    ?.querySelector<HTMLElement>(`[data-tab-id="${next.id}"]`)
    ?.focus();
}
</script>

<template>
  <div
    class="flex h-[40px] shrink-0 items-end px-2.5 shadow-[inset_0_-1px_0_var(--border)]"
    data-testid="code.tabs"
  >
    <div
      role="tablist"
      :aria-label="t('code.tabs.label')"
      class="flex min-w-0 flex-1 items-end overflow-x-auto"
    >
      <div
        v-for="(tab, index) in tabs.strip"
        :key="tab.id"
        role="tab"
        :aria-selected="tab.id === selectedId"
        :tabindex="tab.id === tabs.activeId ? 0 : -1"
        :data-tab-id="tab.id"
        :data-testid="`code.tab.${tab.id}`"
        class="group relative flex h-[40px] max-w-56 shrink-0 cursor-default items-center gap-[7px] px-3 text-sm transition-colors duration-[var(--suite-motion-medium)] select-none"
        :class="tab.id === selectedId ? 'text-text font-medium' : 'text-text-2 hover:text-text'"
        @click="activate(tab)"
        @auxclick.prevent="(e: MouseEvent) => e.button === 1 && close(tab)"
        @keydown="(e: KeyboardEvent) => onKeydown(e, index)"
      >
        <component
          :is="'runId' in tab ? History : FileCode"
          class="size-[13px]"
          :class="{ 'text-accent-strong': tab.id === selectedId }"
          aria-hidden="true"
        />
        <span class="truncate" :title="tab.title" :data-testid="`code.tab.${tab.id}.title`">{{
          tab.title
        }}</span>
        <!-- For the mouse only: a button inside a tab is a nested control. The keyboard closes it with ⌘W. -->
        <span
          aria-hidden="true"
          class="hover:bg-surface-3 inline-flex size-5 items-center justify-center rounded-sm opacity-60 group-hover:opacity-100"
          :title="t('code.tabs.close')"
          :data-testid="`code.tab.${tab.id}.close`"
          @click.stop="close(tab)"
        >
          <X class="size-3" />
        </span>
        <span
          v-if="tab.id === selectedId"
          class="bg-selection-bar absolute inset-x-[10px] bottom-0 h-[2px] rounded-[2px]"
          aria-hidden="true"
        />
      </div>
    </div>
  </div>
</template>
