<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import EmptyState from '../../../../../shared/components/EmptyState.vue';
import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import { useExplorerStore } from '../stores/explorer';
import ConnectionHeader from './ConnectionHeader.vue';

// The explorer's sidebar panel (WP 2.1 item 1): the connection header above the object tree.
const store = useExplorerStore();
const { t } = useI18n();
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="explorer.panel">
    <template v-if="store.connectionId">
      <ConnectionHeader />
      <ErrorBlock v-if="store.topError" class="m-2" :error="store.topError" />
      <ul v-else class="min-h-0 flex-1 overflow-auto py-1" data-testid="explorer.tree">
        <li
          v-for="scope in store.scopes"
          :key="scope.key"
          class="truncate px-3 text-sm"
          :data-testid="`explorer.node.${scope.kind === 'root' ? 'database' : scope.kind}.${scope.label}`"
        >
          {{ scope.label }}
        </li>
      </ul>
    </template>
    <EmptyState v-else :title="t('explorer.panel.notConnected')" />
  </div>
</template>
