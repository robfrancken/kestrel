<script setup lang="ts">
import { DatabaseIcon } from '@lucide/vue';

import {
  CommonButton,
  CommonEmpty,
  CommonEmptyContent,
  CommonEmptyDescription,
  CommonEmptyHeader,
  CommonEmptyMedia,
  CommonEmptyTitle,
} from '#ui-kit/common';
</script>

<template>
  <CommonEmpty class="w-96 border">
    <CommonEmptyHeader>
      <CommonEmptyMedia variant="icon"><DatabaseIcon /></CommonEmptyMedia>
      <CommonEmptyTitle>No connections yet</CommonEmptyTitle>
      <CommonEmptyDescription>Add a connection to get started.</CommonEmptyDescription>
    </CommonEmptyHeader>
    <CommonEmptyContent><CommonButton>New connection</CommonButton></CommonEmptyContent>
  </CommonEmpty>
</template>
