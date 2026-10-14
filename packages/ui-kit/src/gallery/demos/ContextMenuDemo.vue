<script setup lang="ts">
import {
  CommonContextMenu,
  CommonContextMenuCheckboxItem,
  CommonContextMenuContent,
  CommonContextMenuGroup,
  CommonContextMenuItem,
  CommonContextMenuLabel,
  CommonContextMenuRadioGroup,
  CommonContextMenuRadioItem,
  CommonContextMenuSeparator,
  CommonContextMenuShortcut,
  CommonContextMenuSub,
  CommonContextMenuSubContent,
  CommonContextMenuSubTrigger,
  CommonContextMenuTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonContextMenu>
    <CommonContextMenuTrigger
      class="flex h-20 w-64 items-center justify-center rounded-md border border-dashed"
      >Right-click here</CommonContextMenuTrigger
    >
    <CommonContextMenuContent class="w-56">
      <CommonContextMenuLabel>Table orders</CommonContextMenuLabel>
      <CommonContextMenuGroup>
        <CommonContextMenuItem
          >Open<CommonContextMenuShortcut>↩</CommonContextMenuShortcut></CommonContextMenuItem
        >
        <CommonContextMenuSub>
          <CommonContextMenuSubTrigger>Copy as</CommonContextMenuSubTrigger>
          <CommonContextMenuSubContent
            ><CommonContextMenuItem>CSV</CommonContextMenuItem></CommonContextMenuSubContent
          >
        </CommonContextMenuSub>
      </CommonContextMenuGroup>
      <CommonContextMenuSeparator />
      <CommonContextMenuCheckboxItem :model-value="true">Show system tables</CommonContextMenuCheckboxItem>
      <CommonContextMenuRadioGroup model-value="name">
        <CommonContextMenuRadioItem value="name">Sort by name</CommonContextMenuRadioItem>
      </CommonContextMenuRadioGroup>
    </CommonContextMenuContent>
  </CommonContextMenu>
</template>
