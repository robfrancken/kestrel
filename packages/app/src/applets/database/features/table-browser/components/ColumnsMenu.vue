<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuCheckboxItem,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuSub,
  CommonDropdownMenuSubContent,
  CommonDropdownMenuSubTrigger,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Columns3 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TableTabController } from '../stores/table-tabs';

// The columns menu (WP 2.2 item 5, DATA-5): show or hide and pin each column, and reset the layout. Resizing and
// reordering happen in the grid's header; all of it is saved per table.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
const columns = computed(() => props.controller.columns.view.value.columns);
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
    <CommonDropdownMenuContent
      align="start"
      class="max-h-96 overflow-auto"
      data-testid="tableBrowser.columns.menu"
    >
      <CommonDropdownMenuLabel>{{ t('tableBrowser.columns.show') }}</CommonDropdownMenuLabel>
      <p v-if="columns.length === 0" class="text-muted-foreground px-2 py-1 text-xs">
        {{ t('tableBrowser.columns.empty') }}
      </p>
      <CommonDropdownMenuCheckboxItem
        v-for="column in columns"
        :key="column.key"
        :model-value="!column.hidden"
        :data-testid="`tableBrowser.columns.show.${column.key}`"
        @select.prevent
        @update:model-value="(on: boolean) => controller.columns.setHidden(column.key, !on)"
      >
        {{ column.name }}
      </CommonDropdownMenuCheckboxItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuSub>
        <CommonDropdownMenuSubTrigger data-testid="tableBrowser.columns.pinMenu">
          {{ t('tableBrowser.columns.pin') }}
        </CommonDropdownMenuSubTrigger>
        <CommonDropdownMenuSubContent class="max-h-96 overflow-auto">
          <CommonDropdownMenuCheckboxItem
            v-for="column in columns"
            :key="column.key"
            :model-value="column.pinned === true"
            :data-testid="`tableBrowser.columns.pin.${column.key}`"
            @select.prevent
            @update:model-value="(on: boolean) => controller.columns.setPinned(column.key, on)"
          >
            {{ column.name }}
          </CommonDropdownMenuCheckboxItem>
        </CommonDropdownMenuSubContent>
      </CommonDropdownMenuSub>
      <CommonDropdownMenuItem data-testid="tableBrowser.columns.reset" @select="controller.columns.reset()">
        {{ t('tableBrowser.columns.reset') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
