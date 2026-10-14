<script setup lang="ts">
import {
  CommonButton,
  CommonSheet,
  CommonSheetClose,
  CommonSheetContent,
  CommonSheetDescription,
  CommonSheetFooter,
  CommonSheetHeader,
  CommonSheetTitle,
  CommonSheetTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonSheet>
    <CommonSheetTrigger as-child
      ><CommonButton variant="outline">Row detail</CommonButton></CommonSheetTrigger
    >
    <CommonSheetContent>
      <CommonSheetHeader>
        <CommonSheetTitle>Row 42</CommonSheetTitle>
        <CommonSheetDescription>orders · id = 42</CommonSheetDescription>
      </CommonSheetHeader>
      <CommonSheetFooter
        ><CommonSheetClose as-child><CommonButton>Done</CommonButton></CommonSheetClose></CommonSheetFooter
      >
    </CommonSheetContent>
  </CommonSheet>
</template>
