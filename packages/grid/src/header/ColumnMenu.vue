<script setup lang="ts">
import { EllipsisVertical } from '@lucide/vue';
import {
  CommonDropdownMenu,
  CommonDropdownMenuCheckboxItem,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';

import type { GridLabels } from '../labels';
import type { GridColumn } from '../types';

// The column menu (WP 1.9 item 3): pin or unpin this column (DATA-5), hide it, or show and hide any column. The
// grid turns the choices into `column-pin` and `column-visibility` events.
const props = defineProps<{
  column: string;
  columns: readonly GridColumn[];
  hidden: ReadonlySet<string>;
  /** Whether the menu offers Pin/Unpin column, and whether this column is pinned. */
  pinnable: boolean;
  pinned: boolean;
  labels: GridLabels;
}>();
const emit = defineEmits<{
  hide: [column: string];
  toggle: [column: string, visible: boolean];
  pin: [column: string, pinned: boolean];
}>();

/** The last visible column can't be hidden: a grid with no columns has nothing to bring them back from. */
const isLastVisible = (key: string) =>
  !props.hidden.has(key) && props.columns.filter((column) => !props.hidden.has(column.key)).length <= 1;
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <button
        type="button"
        data-testid="grid.header.menu"
        class="grid-header-button"
        :aria-label="labels.columnMenu"
        @click.stop
      >
        <EllipsisVertical :size="12" aria-hidden="true" />
      </button>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end" class="max-h-96 overflow-y-auto">
      <CommonDropdownMenuItem
        v-if="pinnable"
        data-testid="grid.columnMenu.pin"
        @click="emit('pin', column, !pinned)"
      >
        {{ pinned ? labels.unpinColumn : labels.pinColumn }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        data-testid="grid.columnMenu.hide"
        :disabled="isLastVisible(column)"
        @click="emit('hide', column)"
      >
        {{ labels.hideColumn }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuLabel>{{ labels.columns }}</CommonDropdownMenuLabel>
      <CommonDropdownMenuCheckboxItem
        v-for="item in columns"
        :key="item.key"
        data-testid="grid.columnMenu.column"
        :data-column="item.key"
        :model-value="!hidden.has(item.key)"
        :disabled="isLastVisible(item.key)"
        @select.prevent
        @click="emit('toggle', item.key, hidden.has(item.key))"
      >
        {{ item.name }}
      </CommonDropdownMenuCheckboxItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
