<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { Search, X } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsTreeStore } from '#app/applets/database/features/connections/stores/tree';

// "Find a database" (UI-4a; UI-21, board NebList, in the page header): filters the list by name, host, database, file or
// environment. Its own clear button replaces the browser's search cancel button, which would show beside it.
const { t } = useI18n();
const tree = useConnectionsTreeStore();
</script>

<template>
  <div class="relative w-[200px]">
    <Search class="text-text-3 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
    <CommonInput
      v-model="tree.query"
      class="bg-background h-[calc(var(--suite-row-height)-2px)] rounded-[9px] pr-9 pl-9 [&::-webkit-search-cancel-button]:appearance-none"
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
</template>
