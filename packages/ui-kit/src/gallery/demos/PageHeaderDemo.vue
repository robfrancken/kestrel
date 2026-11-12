<script setup lang="ts">
import {
  CommonBreadcrumb,
  CommonBreadcrumbItem,
  CommonBreadcrumbLink,
  CommonBreadcrumbList,
  CommonBreadcrumbPage,
  CommonBreadcrumbSeparator,
  CommonButton,
  CommonDropdownMenuItem,
} from '#ui-kit/common';
import { CommonPageHeader, CommonPageHeaderAction } from '#ui-kit/common/page-header';
import { CommonStatusLine } from '#ui-kit/common/status-line';
</script>

<template>
  <CommonPageHeader title="Production" data-testid="gallery.pageHeader" class="max-w-[960px]">
    <template #breadcrumb>
      <CommonBreadcrumb>
        <CommonBreadcrumbList>
          <CommonBreadcrumbItem
            ><CommonBreadcrumbLink href="#">Environments</CommonBreadcrumbLink></CommonBreadcrumbItem
          >
          <CommonBreadcrumbSeparator />
          <CommonBreadcrumbItem><CommonBreadcrumbPage>Production</CommonBreadcrumbPage></CommonBreadcrumbItem>
        </CommonBreadcrumbList>
      </CommonBreadcrumb>
    </template>
    <template #status>
      <CommonStatusLine tone="success">Deployed 2 hours ago from main</CommonStatusLine>
    </template>
    <template #actions>
      <CommonButton variant="outline">Open site</CommonButton>
      <CommonPageHeaderAction>Deploy</CommonPageHeaderAction>
    </template>
    <template #menu>
      <CommonDropdownMenuItem>Rename</CommonDropdownMenuItem>
      <CommonDropdownMenuItem>Roll back</CommonDropdownMenuItem>
    </template>
  </CommonPageHeader>
</template>
