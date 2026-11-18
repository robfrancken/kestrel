<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { isLoud } from '#app/shell/cue';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { headerLine } from '../composables/header-line';
import { useExplorerStore } from '../stores/explorer';
import DatabaseSwitcher from './DatabaseSwitcher.vue';
import SchemaFilter from './SchemaFilter.vue';

// The connection header (WP 2.1 item 1; UI-4a, board NebTable): "← Databases", the name and environment, the server
// version, and the database switcher and schema filter where the engine has them (DriverCapabilities, never engine
// ids). The environment is plain text after a dot, as the database list shows it; the title bar's pill and line and
// the status bar's badge are the loud cue, so production isn't shown four times over (UI design pass, from #609). "← Databases" shows the start page's list; the connection stays open behind it, and opening it again from the
// list comes straight back.
const store = useExplorerStore();
const workspace = useWorkspaceStore();
const { t } = useI18n();
/** Staging and production keep their own colour, as everywhere; below them the connection's colour, when it has one. */
const dotColor = computed(() =>
  store.config && !isLoud(store.config.environment) ? store.config.color : null,
);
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
    class="flex flex-col gap-1.5 px-3 pt-3 pb-2"
    data-testid="explorer.header"
  >
    <CommonButton
      variant="link"
      class="text-text-2 h-auto self-start p-0 text-xs"
      data-testid="explorer.back"
      @click="workspace.setActiveConnection(null)"
      >{{ t('explorer.back') }}</CommonButton
    >
    <div class="flex min-w-0 items-center gap-2">
      <span
        class="truncate font-semibold"
        translate="no"
        :title="store.config.name"
        data-testid="explorer.header.name"
        >{{ store.config.name }}</span
      >
      <span
        class="text-text-2 ml-auto flex shrink-0 items-center gap-1.5 text-xs"
        data-testid="explorer.header.environment"
      >
        <ConnectionColorDot class="size-2" :color="dotColor" :environment="store.config.environment" />
        {{ t(`shell.environment.${store.config.environment}`) }}
      </span>
    </div>
    <div class="text-text-3 truncate text-xs" :title="line" data-testid="explorer.header.version">
      {{ line }}
    </div>
    <div
      v-if="store.capabilities?.multipleDatabases || store.capabilities?.schemas"
      class="flex items-center gap-1"
    >
      <DatabaseSwitcher v-if="store.capabilities?.multipleDatabases">
        <CommonButton
          variant="ghost"
          size="sm"
          class="bg-surface-3 h-7 min-w-0 flex-1 justify-start rounded-md px-2 font-normal"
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
