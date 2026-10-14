<script setup lang="ts">
import { EllipsisIcon, RefreshCwIcon } from '@lucide/vue';

import {
  CommonSidebar,
  CommonSidebarContent,
  CommonSidebarFooter,
  CommonSidebarGroup,
  CommonSidebarGroupAction,
  CommonSidebarGroupContent,
  CommonSidebarGroupLabel,
  CommonSidebarHeader,
  CommonSidebarInput,
  CommonSidebarInset,
  CommonSidebarMenu,
  CommonSidebarMenuAction,
  CommonSidebarMenuBadge,
  CommonSidebarMenuButton,
  CommonSidebarMenuItem,
  CommonSidebarMenuSkeleton,
  CommonSidebarMenuSub,
  CommonSidebarMenuSubButton,
  CommonSidebarMenuSubItem,
  CommonSidebarProvider,
  CommonSidebarRail,
  CommonSidebarSeparator,
  CommonSidebarTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonSidebarProvider class="min-h-0 h-64 w-[36rem] overflow-hidden rounded-md border">
    <CommonSidebar collapsible="none">
      <CommonSidebarHeader><CommonSidebarInput placeholder="Filter" /></CommonSidebarHeader>
      <CommonSidebarContent>
        <CommonSidebarGroup>
          <CommonSidebarGroupLabel>Tables</CommonSidebarGroupLabel>
          <CommonSidebarGroupAction aria-label="Refresh"><RefreshCwIcon /></CommonSidebarGroupAction>
          <CommonSidebarGroupContent>
            <CommonSidebarMenu>
              <CommonSidebarMenuItem>
                <CommonSidebarMenuButton :is-active="true">orders</CommonSidebarMenuButton>
                <CommonSidebarMenuAction aria-label="More"><EllipsisIcon /></CommonSidebarMenuAction>
                <CommonSidebarMenuBadge>12k</CommonSidebarMenuBadge>
                <CommonSidebarMenuSub>
                  <CommonSidebarMenuSubItem
                    ><CommonSidebarMenuSubButton>id</CommonSidebarMenuSubButton></CommonSidebarMenuSubItem
                  >
                </CommonSidebarMenuSub>
              </CommonSidebarMenuItem>
              <CommonSidebarMenuItem><CommonSidebarMenuSkeleton /></CommonSidebarMenuItem>
            </CommonSidebarMenu>
          </CommonSidebarGroupContent>
        </CommonSidebarGroup>
        <CommonSidebarSeparator />
      </CommonSidebarContent>
      <CommonSidebarFooter>prod-eu</CommonSidebarFooter>
      <CommonSidebarRail />
    </CommonSidebar>
    <CommonSidebarInset class="p-2"><CommonSidebarTrigger /> Tab content</CommonSidebarInset>
  </CommonSidebarProvider>
</template>
