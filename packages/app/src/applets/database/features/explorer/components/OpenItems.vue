<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { titleIsName, titleOf } from '#app/shell/tabs/title';
import { useShellInternal } from '#app/shell/use-shell';

// What is open on this connection (UI-4a, board NebQuery): its tabs, by title, above the objects; a click brings one
// forward. Nothing shows while nothing is open.
const shell = useShellInternal();
const { t } = useI18n();
const headingId = useId();

const items = computed(() =>
  shell.workspace.tabs.map((tab) => ({
    id: tab.id,
    title: titleOf(shell.registry, tab),
    name: titleIsName(shell.registry, tab),
    active: shell.workspace.activeTab?.id === tab.id,
  })),
);
</script>

<template>
  <nav
    v-if="items.length > 0"
    :aria-labelledby="headingId"
    class="flex flex-col px-2 pb-2"
    data-testid="explorer.open"
  >
    <h3 :id="headingId" class="text-text-3 m-0 px-2 pb-1 text-xs font-medium">
      {{ t('explorer.open.title') }}
    </h3>
    <CommonButton
      v-for="item in items"
      :key="item.id"
      variant="ghost"
      size="sm"
      class="h-[var(--suite-row-height)] justify-start px-2 font-normal"
      :class="item.active ? 'bg-surface-3 text-text font-medium' : 'text-text-2'"
      :aria-current="item.active ? 'page' : undefined"
      :data-testid="`explorer.open.${item.id}`"
      @click="shell.tabs.activate(item.id)"
    >
      <span class="truncate" :translate="item.name ? 'no' : undefined">{{ item.title }}</span>
    </CommonButton>
  </nav>
</template>
