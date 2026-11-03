<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { Search, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { environmentCounts } from '#app/applets/database/features/connections/composables/format';
import { useConnectionsTreeStore } from '#app/applets/database/features/connections/stores/tree';

// Search and the environment filter (approved design): the search box filters by name, host, database or file; the
// segmented control by environment, offering All and only the environments in use, each with its count. The chips
// are toggle buttons (aria-pressed) in a labelled group.
const { t } = useI18n();
const store = useConnectionsStore();
const tree = useConnectionsTreeStore();

const chips = computed(() => [
  {
    key: 'all',
    environment: null,
    label: t('connections.welcome.allEnvironments'),
    count: store.connections.length,
  },
  ...environmentCounts(store.connections).map(({ environment, count }) => ({
    key: environment,
    environment,
    label: t(`shell.environment.${environment}`),
    count,
  })),
]);
</script>

<template>
  <div class="flex flex-wrap items-center gap-2.5">
    <div class="relative min-w-[240px] flex-1">
      <Search class="text-text-2 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
      <CommonInput
        v-model="tree.query"
        class="bg-surface-1 dark:bg-surface-1 h-[calc(var(--suite-row-height)+7px)] rounded-[7px] pr-9 pl-9 text-[calc(var(--suite-ui-font-size)*13.5/13)]"
        type="search"
        :placeholder="t('connections.welcome.search')"
        :aria-label="t('connections.welcome.search')"
        data-testid="connections.welcome.search"
        @keydown.esc="tree.query = ''"
      />
      <CommonButton
        v-if="tree.query !== ''"
        variant="ghost"
        size="icon-xs"
        class="text-text-3 absolute top-1/2 right-2 -translate-y-1/2"
        :aria-label="t('connections.welcome.clearSearch')"
        :title="t('connections.welcome.clearSearch')"
        data-testid="connections.welcome.search.clear"
        @click="tree.query = ''"
      >
        <X class="size-3.5" />
      </CommonButton>
    </div>
    <div
      role="group"
      :aria-label="t('connections.welcome.environments')"
      class="border-line bg-surface-1 flex h-[calc(var(--suite-row-height)+7px)] items-center gap-0.5 overflow-x-auto rounded-[7px] border p-[3px]"
      data-testid="connections.welcome.envFilter"
    >
      <CommonButton
        v-for="chip in chips"
        :key="chip.key"
        variant="ghost"
        size="sm"
        class="text-text-2 hover:text-text h-full gap-[7px] rounded-[5px] px-2.5 text-[calc(var(--suite-ui-font-size)*12.5/13)] hover:bg-transparent dark:hover:bg-transparent"
        :class="
          tree.environment === chip.environment
            ? 'bg-surface-3 dark:bg-surface-3 text-text shadow-[inset_0_0_0_1px_var(--input)]'
            : ''
        "
        :aria-pressed="tree.environment === chip.environment"
        :data-testid="`connections.welcome.env.${chip.key}`"
        @click="tree.environment = chip.environment"
      >
        <span
          class="size-[7px] shrink-0 rounded-full"
          :style="{ background: chip.environment ? `var(--env-${chip.environment})` : 'var(--text-3)' }"
          aria-hidden="true"
        />{{ chip.label }}
        <span class="text-text-3 text-[calc(var(--suite-ui-font-size)*11.5/13)] tabular-nums">{{
          chip.count
        }}</span>
      </CommonButton>
    </div>
  </div>
</template>
