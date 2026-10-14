<script setup lang="ts">
import {
  CommonButton,
  CommonDrawer,
  CommonDrawerClose,
  CommonDrawerContent,
  CommonDrawerDescription,
  CommonDrawerFooter,
  CommonDrawerHeader,
  CommonDrawerOverlay,
  CommonDrawerTitle,
  CommonDrawerTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonDrawer>
    <CommonDrawerTrigger as-child
      ><CommonButton variant="outline">Open drawer</CommonButton></CommonDrawerTrigger
    >
    <CommonDrawerOverlay />
    <CommonDrawerContent>
      <CommonDrawerHeader>
        <CommonDrawerTitle>Jobs</CommonDrawerTitle>
        <CommonDrawerDescription>Running exports and imports.</CommonDrawerDescription>
      </CommonDrawerHeader>
      <CommonDrawerFooter
        ><CommonDrawerClose as-child
          ><CommonButton>Close</CommonButton></CommonDrawerClose
        ></CommonDrawerFooter
      >
    </CommonDrawerContent>
  </CommonDrawer>
</template>
