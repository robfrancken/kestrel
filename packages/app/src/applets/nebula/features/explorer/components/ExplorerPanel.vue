<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import EmptyState from '../../../../../shared/components/EmptyState.vue';
import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import ErrorDialog from '../../../../../shared/components/ErrorDialog.vue';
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
        <div class="px-2 py-1.5">
          <CommonInput
            :model-value="store.filter"
            class="h-7 text-sm"
            type="search"
            :placeholder="t('explorer.filter.placeholder')"
            :aria-label="t('explorer.filter.label')"
            data-testid="explorer.filter"
            @update:model-value="(value) => store.setFilter(String(value))"
          />
        </div>
        <ObjectTree />
      </template>
    </template>
    <EmptyState v-else :title="t('explorer.panel.notConnected')" />
    <ErrorDialog v-model:failure="store.failure" />
  </div>
</template>
