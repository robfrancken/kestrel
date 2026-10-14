<script setup lang="ts">
import { DatabaseIcon } from '@lucide/vue';

import {
  CommonButton,
  CommonItem,
  CommonItemActions,
  CommonItemContent,
  CommonItemDescription,
  CommonItemFooter,
  CommonItemGroup,
  CommonItemHeader,
  CommonItemMedia,
  CommonItemSeparator,
  CommonItemTitle,
} from '#ui-kit/common';
</script>

<template>
  <CommonItemGroup class="w-96">
    <CommonItem variant="outline">
      <CommonItemHeader>Recent</CommonItemHeader>
      <CommonItemMedia variant="icon"><DatabaseIcon /></CommonItemMedia>
      <CommonItemContent>
        <CommonItemTitle>prod-eu</CommonItemTitle>
        <CommonItemDescription>PostgreSQL · production</CommonItemDescription>
      </CommonItemContent>
      <CommonItemActions><CommonButton variant="outline">Open</CommonButton></CommonItemActions>
      <CommonItemFooter>Last used today</CommonItemFooter>
    </CommonItem>
    <CommonItemSeparator />
  </CommonItemGroup>
</template>
