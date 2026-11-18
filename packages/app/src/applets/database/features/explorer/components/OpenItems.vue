<script setup lang="ts">
import { CommonBadge, CommonButton } from '@suite/ui-kit';
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { titleIsName, titleOf } from '#app/shell/tabs/title';
import { useShellInternal } from '#app/shell/use-shell';

// What is open on this connection (UI-4a, board NebQuery; UI-21, board NebTable): its tabs, each with its type's icon
// and title, above the objects; the front one raised in white, and an amber count beside a tab with unsaved changes
// (its tab type's `status().count`). A click brings one forward. Nothing shows while nothing is open. Past about a
// third of the panel the list scrolls, keeping the front tab in view (the hunt of 2026-11-18).
const shell = useShellInternal();
const { t } = useI18n();
const headingId = useId();
const list = useTemplateRef<HTMLElement>('list');

const items = computed(() =>
  shell.workspace.tabs.map((tab) => {
    const type = shell.registry.tabTypes.get(tab.type);
    const title = titleOf(shell.registry, tab);
    const count = type?.status?.(tab)?.count ?? 0;
    return {
      id: tab.id,
      title,
      icon: type?.icon ?? null,
      name: titleIsName(shell.registry, tab),
      active: shell.workspace.activeTab?.id === tab.id,
      count,
      label: count > 0 ? t('explorer.open.unsaved', { title, count }, count) : undefined,
    };
  }),
);

watch(
  () => shell.workspace.activeTab?.id,
  async (id) => {
    await nextTick();
    if (id === undefined) return;
    list.value
      ?.querySelector<HTMLElement>(`[data-testid="explorer.open.${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  },
);
</script>

<template>
  <!-- At most about a third of the panel: past that the list scrolls under its heading, so the object tree below keeps
       its room however many tabs are open (the hunt of 2026-11-18). -->
  <nav
    v-if="items.length > 0"
    :aria-labelledby="headingId"
    class="flex max-h-[35%] min-h-0 shrink-0 flex-col gap-0.5 pb-3"
    data-testid="explorer.open"
  >
    <h3 :id="headingId" class="text-text-3 m-0 px-4 pb-1 text-xs font-medium">
      {{ t('explorer.open.title') }}
    </h3>
    <div
      ref="list"
      class="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2"
      data-testid="explorer.open.list"
    >
      <CommonButton
        v-for="item in items"
        :key="item.id"
        variant="ghost"
        size="sm"
        class="h-[calc(var(--suite-row-height)+2px)] shrink-0 justify-start gap-2 rounded-[9px] px-2 font-normal"
        :class="
          item.active
            ? 'bg-background text-text hover:bg-background font-medium shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)]'
            : 'text-text-2'
        "
        :aria-current="item.active ? 'page' : undefined"
        :aria-label="item.label"
        :data-testid="`explorer.open.${item.id}`"
        @click="shell.tabs.activate(item.id)"
      >
        <component
          :is="item.icon"
          v-if="item.icon"
          class="text-text-3 size-3.5 shrink-0"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 truncate text-left" :translate="item.name ? 'no' : undefined">{{
          item.title
        }}</span>
        <CommonBadge
          v-if="item.count > 0"
          tone="warning"
          :dot="false"
          class="h-[18px] px-1.5 tabular-nums"
          :data-testid="`explorer.open.${item.id}.count`"
          >{{ item.count }}</CommonBadge
        >
      </CommonButton>
    </div>
  </nav>
</template>
