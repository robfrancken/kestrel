<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import EngineIcon from '../../../../../shared/components/EngineIcon.vue';
import EnvironmentBadge from '../../../../../shared/components/EnvironmentBadge.vue';
import { useExplorerStore } from '../stores/explorer';
import DatabaseSwitcher from './DatabaseSwitcher.vue';
import SchemaFilter from './SchemaFilter.vue';

// The connection header (WP 2.1 item 1): name, environment badge, engine icon, server version, and the database
// switcher and schema filter where the engine has them (DriverCapabilities, never engine ids).
const store = useExplorerStore();
const { t } = useI18n();
</script>

<template>
  <header
    v-if="store.config && store.info"
    class="flex flex-col gap-1 border-b px-3 py-2"
    data-testid="explorer.header"
  >
    <div class="flex min-w-0 items-center gap-2">
      <EngineIcon :engine="store.info.engine" />
      <span class="truncate text-sm font-medium" data-testid="explorer.header.name">{{
        store.config.name
      }}</span>
      <EnvironmentBadge class="ml-auto shrink-0" :environment="store.config.environment" />
    </div>
    <div class="text-muted-foreground truncate text-xs" data-testid="explorer.header.version">
      {{ store.serverVersion }}
    </div>
    <div class="flex items-center gap-1">
      <DatabaseSwitcher v-if="store.capabilities?.multipleDatabases">
        <CommonButton
          variant="ghost"
          size="sm"
          class="h-6 min-w-0 flex-1 justify-start px-1.5"
          :aria-label="t('explorer.header.switchDatabase')"
          data-testid="explorer.header.database"
        >
          <span v-if="store.database !== null" class="truncate">{{
            t('explorer.header.database', { name: store.database })
          }}</span>
          <span v-else class="text-muted-foreground truncate" data-testid="explorer.header.noDatabase">{{
            t('explorer.header.chooseDatabase')
          }}</span>
          <ChevronDown class="ml-auto size-3.5" />
        </CommonButton>
      </DatabaseSwitcher>
      <SchemaFilter v-if="store.capabilities?.schemas" />
    </div>
  </header>
</template>
