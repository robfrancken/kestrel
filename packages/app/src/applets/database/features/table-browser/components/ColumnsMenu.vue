<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuLabel,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Columns3 } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import type { TableTabController } from '../stores/table-tabs';

// The columns menu (WP 2.2 item 5): show, hide and pin columns, and reset the layout.
defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        size="sm"
        variant="ghost"
        :aria-label="t('tableBrowser.toolbar.columns')"
        data-testid="tableBrowser.toolbar.columns"
      >
        <Columns3 class="size-4" />
        <span class="hidden lg:inline">{{ t('tableBrowser.toolbar.columns') }}</span>
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="start" data-testid="tableBrowser.columns.menu">
      <CommonDropdownMenuLabel>{{ t('tableBrowser.toolbar.columns') }}</CommonDropdownMenuLabel>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
