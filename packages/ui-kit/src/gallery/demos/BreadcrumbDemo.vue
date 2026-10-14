<script setup lang="ts">
import {
  CommonBreadcrumb,
  CommonBreadcrumbEllipsis,
  CommonBreadcrumbItem,
  CommonBreadcrumbLink,
  CommonBreadcrumbList,
  CommonBreadcrumbPage,
  CommonBreadcrumbSeparator,
} from '#ui-kit/common';
</script>

<template>
  <CommonBreadcrumb>
    <CommonBreadcrumbList>
      <CommonBreadcrumbItem
        ><CommonBreadcrumbLink href="#">prod-eu</CommonBreadcrumbLink></CommonBreadcrumbItem
      >
      <CommonBreadcrumbSeparator />
      <CommonBreadcrumbItem><CommonBreadcrumbEllipsis /></CommonBreadcrumbItem>
      <CommonBreadcrumbSeparator />
      <CommonBreadcrumbItem><CommonBreadcrumbPage>orders</CommonBreadcrumbPage></CommonBreadcrumbItem>
    </CommonBreadcrumbList>
  </CommonBreadcrumb>
</template>
