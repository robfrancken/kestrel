<script setup lang="ts">
import {
  CommonMenubar,
  CommonMenubarCheckboxItem,
  CommonMenubarContent,
  CommonMenubarGroup,
  CommonMenubarItem,
  CommonMenubarLabel,
  CommonMenubarMenu,
  CommonMenubarRadioGroup,
  CommonMenubarRadioItem,
  CommonMenubarSeparator,
  CommonMenubarShortcut,
  CommonMenubarSub,
  CommonMenubarSubContent,
  CommonMenubarSubTrigger,
  CommonMenubarTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonMenubar>
    <CommonMenubarMenu>
      <CommonMenubarTrigger>File</CommonMenubarTrigger>
      <CommonMenubarContent>
        <CommonMenubarLabel>Connection</CommonMenubarLabel>
        <CommonMenubarGroup>
          <CommonMenubarItem
            >New connection<CommonMenubarShortcut>⌘N</CommonMenubarShortcut></CommonMenubarItem
          >
          <CommonMenubarSub>
            <CommonMenubarSubTrigger>Import from</CommonMenubarSubTrigger>
            <CommonMenubarSubContent
              ><CommonMenubarItem>TablePlus</CommonMenubarItem></CommonMenubarSubContent
            >
          </CommonMenubarSub>
        </CommonMenubarGroup>
        <CommonMenubarSeparator />
        <CommonMenubarCheckboxItem :model-value="true">Restore tabs</CommonMenubarCheckboxItem>
        <CommonMenubarRadioGroup model-value="compact">
          <CommonMenubarRadioItem value="compact">Compact</CommonMenubarRadioItem>
        </CommonMenubarRadioGroup>
      </CommonMenubarContent>
    </CommonMenubarMenu>
  </CommonMenubar>
</template>
