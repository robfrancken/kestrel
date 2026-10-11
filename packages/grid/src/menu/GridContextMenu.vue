<script setup lang="ts">
import { CommonContextMenu, CommonContextMenuContent, CommonContextMenuTrigger } from '@suite/ui-kit';

import type { GridMenuItem } from '../types';
import MenuItems from './MenuItems.vue';

// The grid's context menu (WP 1.9 item 9) through CommonContextMenu. The default slot is the trigger: the
// grid's scroll element. DataGrid decides the items when the contextmenu event reaches it (and cancels the
// event when there are none); this component only renders them. Closing hands focus back to the grid.
defineProps<{ items: readonly GridMenuItem[] }>();
const emit = defineEmits<{ closed: [] }>();

function onCloseAutoFocus(event: Event): void {
  event.preventDefault();
  emit('closed');
}
</script>

<template>
  <CommonContextMenu>
    <CommonContextMenuTrigger as-child>
      <slot />
    </CommonContextMenuTrigger>
    <CommonContextMenuContent data-testid="grid.menu" class="min-w-48" @close-auto-focus="onCloseAutoFocus">
      <MenuItems :items="items" />
    </CommonContextMenuContent>
  </CommonContextMenu>
</template>
