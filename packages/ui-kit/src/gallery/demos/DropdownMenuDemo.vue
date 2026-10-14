<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuCheckboxItem,
  CommonDropdownMenuContent,
  CommonDropdownMenuGroup,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuPortal,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuShortcut,
  CommonDropdownMenuSub,
  CommonDropdownMenuSubContent,
  CommonDropdownMenuSubTrigger,
  CommonDropdownMenuTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child
      ><CommonButton variant="outline">Export</CommonButton></CommonDropdownMenuTrigger
    >
    <CommonDropdownMenuPortal>
      <CommonDropdownMenuContent class="w-56">
        <CommonDropdownMenuLabel>Format</CommonDropdownMenuLabel>
        <CommonDropdownMenuGroup>
          <CommonDropdownMenuItem
            >CSV<CommonDropdownMenuShortcut>⌘E</CommonDropdownMenuShortcut></CommonDropdownMenuItem
          >
          <CommonDropdownMenuSub>
            <CommonDropdownMenuSubTrigger>JSON</CommonDropdownMenuSubTrigger>
            <CommonDropdownMenuSubContent
              ><CommonDropdownMenuItem>NDJSON</CommonDropdownMenuItem></CommonDropdownMenuSubContent
            >
          </CommonDropdownMenuSub>
        </CommonDropdownMenuGroup>
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuCheckboxItem :model-value="true">Include header</CommonDropdownMenuCheckboxItem>
        <CommonDropdownMenuRadioGroup model-value="lf">
          <CommonDropdownMenuRadioItem value="lf">LF line endings</CommonDropdownMenuRadioItem>
        </CommonDropdownMenuRadioGroup>
      </CommonDropdownMenuContent>
    </CommonDropdownMenuPortal>
  </CommonDropdownMenu>
</template>
