<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { Search } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import { useShell } from '#app/shell/use-shell';
import { useExplorerStore } from '../stores/explorer';
import ConnectionHeader from './ConnectionHeader.vue';
import ObjectTree from './ObjectTree.vue';
import OpenItems from './OpenItems.vue';

// The explorer's sidebar panel (WP 2.1 item 1), the connected database's narrow left list (UI-4a, board NebTable):
// the connection header, "Find a table", what is open, the objects (tables, then the other kinds in one line), and New
// query at the foot.
const store = useExplorerStore();
const shell = useShell();
const { t } = useI18n();
const newQuery = (): void => void shell.commands.execute('query.newTab').catch(() => undefined);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="explorer.panel">
    <template v-if="store.connectionId">
      <ConnectionHeader />
      <ErrorBlock v-if="store.topError" class="m-2" :error="store.topError" />
      <template v-else>
        <div class="relative px-3 pb-2">
          <Search
            class="text-text-3 pointer-events-none absolute top-[calc(50%-0.25rem)] left-5 size-[13px] -translate-y-1/2"
          />
          <CommonInput
            :model-value="store.filter"
            class="bg-surface-3 h-[var(--suite-row-height)] border-0 pl-8 text-sm"
            type="search"
            :placeholder="t('explorer.filter.placeholder')"
            :aria-label="t('explorer.filter.label')"
            data-testid="explorer.filter"
            @update:model-value="(value) => store.setFilter(String(value))"
          />
        </div>
        <OpenItems />
        <ObjectTree />
        <div v-if="shell.commands.exists('query.newTab')" class="border-line-faint border-t p-2">
          <CommonButton
            variant="secondary"
            size="sm"
            class="w-full"
            data-testid="explorer.newQuery"
            @click="newQuery"
            >{{ t('explorer.newQuery') }}</CommonButton
          >
        </div>
      </template>
    </template>
    <EmptyState v-else :title="t('explorer.panel.notConnected')" />
    <ErrorDialog v-model:failure="store.failure" />
  </div>
</template>
