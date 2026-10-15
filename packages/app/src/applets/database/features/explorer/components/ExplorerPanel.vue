<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { Search } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useExplorerStore } from '../stores/explorer';
import ConnectionHeader from './ConnectionHeader.vue';
import ObjectTree from './ObjectTree.vue';

// The explorer's sidebar panel (WP 2.1 item 1): the connection header above the object tree.
const store = useExplorerStore();
const { t } = useI18n();
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="explorer.panel">
    <template v-if="store.connectionId">
      <ConnectionHeader />
      <ErrorBlock v-if="store.topError" class="m-2" :error="store.topError" />
      <template v-else>
        <div class="relative px-3 py-1.5">
          <Search
            class="text-text-3 pointer-events-none absolute top-1/2 left-5 size-[13px] -translate-y-1/2"
          />
          <CommonInput
            :model-value="store.filter"
            class="h-[31px] pr-12 pl-8 text-sm"
            type="search"
            :placeholder="t('explorer.filter.placeholder')"
            :aria-label="t('explorer.filter.label')"
            data-testid="explorer.filter"
            @update:model-value="(value) => store.setFilter(String(value))"
          />
          <ShortcutHint command-id="explorer.filter" class="absolute top-1/2 right-5 -translate-y-1/2" />
        </div>
        <ObjectTree />
      </template>
    </template>
    <EmptyState v-else :title="t('explorer.panel.notConnected')" />
    <ErrorDialog v-model:failure="store.failure" />
  </div>
</template>
