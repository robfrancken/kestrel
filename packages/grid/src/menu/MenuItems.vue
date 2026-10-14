<script setup lang="ts">
import {
  CommonContextMenuItem,
  CommonContextMenuSeparator,
  CommonContextMenuShortcut,
  CommonContextMenuSub,
  CommonContextMenuSubContent,
  CommonContextMenuSubTrigger,
} from '@suite/ui-kit';

import type { GridMenuItem } from '../types';

// One level of GridMenuItem[] (02 §9.4); submenus render this component again.
defineOptions({ name: 'MenuItems' });
defineProps<{ items: readonly GridMenuItem[] }>();
</script>

<template>
  <template v-for="(item, i) in items" :key="item.type === 'item' ? item.id : `${item.type}-${i}`">
    <CommonContextMenuSeparator v-if="item.type === 'separator'" data-testid="grid.menu.separator" />
    <CommonContextMenuSub v-else-if="item.type === 'submenu'">
      <CommonContextMenuSubTrigger data-testid="grid.menu.submenu">{{
        item.label
      }}</CommonContextMenuSubTrigger>
      <CommonContextMenuSubContent>
        <MenuItems :items="item.items" />
      </CommonContextMenuSubContent>
    </CommonContextMenuSub>
    <CommonContextMenuItem
      v-else
      data-testid="grid.menu.item"
      :data-id="item.id"
      :title="item.title"
      :disabled="item.disabled"
      :variant="item.destructive ? 'destructive' : 'default'"
      @select="item.run()"
    >
      <component :is="item.icon" v-if="item.icon" aria-hidden="true" />
      {{ item.label }}
      <CommonContextMenuShortcut v-if="item.shortcut">{{ item.shortcut }}</CommonContextMenuShortcut>
    </CommonContextMenuItem>
  </template>
</template>
