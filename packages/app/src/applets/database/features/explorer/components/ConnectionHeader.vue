<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EngineIcon from '#app/shared/components/EngineIcon.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { headerLine } from '../composables/header-line';
import { useExplorerStore } from '../stores/explorer';
import DatabaseSwitcher from './DatabaseSwitcher.vue';
import SchemaFilter from './SchemaFilter.vue';

// The connection header (WP 2.1 item 1): name, environment badge, engine icon, server version, and the database
// switcher and schema filter where the engine has them (DriverCapabilities, never engine ids).
const store = useExplorerStore();
const { t } = useI18n();
const line = computed(() =>
  store.config
    ? headerLine(store.serverVersion, store.config, {
        via: (hop) => (hop === '' ? t('explorer.header.viaSsh') : t('explorer.header.via', { hop })),
        separator: t('explorer.header.separator'),
      })
    : '',
);
</script>

<template>
  <header
    v-if="store.config && store.info"
    class="border-line bg-surface-1 m-2 flex flex-col gap-1 rounded-xl border px-3 py-2.5"
    data-testid="explorer.header"
  >
    <div class="flex min-w-0 items-center gap-2">
      <EngineIcon :engine="store.info.engine" />
      <span class="truncate text-sm font-semibold" translate="no" data-testid="explorer.header.name">{{
        store.config.name
      }}</span>
      <EnvironmentBadge class="ml-auto shrink-0" :environment="store.config.environment" />
    </div>
    <div class="text-text-2 truncate text-xs" :title="line" data-testid="explorer.header.version">
      {{ line }}
    </div>
    <div class="flex items-center gap-1">
      <DatabaseSwitcher v-if="store.capabilities?.multipleDatabases">
        <CommonButton
          variant="ghost"
          size="sm"
          class="bg-surface-2 border-line h-7 min-w-0 flex-1 justify-start rounded-md border px-2 font-normal"
          :aria-label="t('explorer.header.switchDatabase')"
          data-testid="explorer.header.database"
        >
          <span v-if="store.database !== null" class="truncate">{{
            t('explorer.header.database', { name: store.database })
          }}</span>
          <span v-else class="text-text-3 truncate" data-testid="explorer.header.noDatabase">{{
            t('explorer.header.chooseDatabase')
          }}</span>
          <ChevronDown class="text-text-3 ml-auto size-3.5" />
        </CommonButton>
      </DatabaseSwitcher>
      <SchemaFilter v-if="store.capabilities?.schemas" />
    </div>
  </header>
</template>
