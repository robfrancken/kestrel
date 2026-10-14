<script setup lang="ts">
import {
  CommonButton,
  CommonPopover,
  CommonPopoverAnchor,
  CommonPopoverContent,
  CommonPopoverTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonPopover>
    <CommonPopoverAnchor />
    <CommonPopoverTrigger as-child
      ><CommonButton variant="outline">Column options</CommonButton></CommonPopoverTrigger
    >
    <CommonPopoverContent>Pin, hide or resize the column.</CommonPopoverContent>
  </CommonPopover>
</template>
