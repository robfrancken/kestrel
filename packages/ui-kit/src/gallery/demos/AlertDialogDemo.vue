<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogAction,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonAlertDialogTrigger,
  CommonButton,
} from '#ui-kit/common';
</script>

<template>
  <CommonAlertDialog>
    <CommonAlertDialogTrigger as-child
      ><CommonButton variant="destructive">Drop table…</CommonButton></CommonAlertDialogTrigger
    >
    <CommonAlertDialogContent>
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>Drop table orders?</CommonAlertDialogTitle>
        <CommonAlertDialogDescription>This can't be undone.</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel>Cancel</CommonAlertDialogCancel>
        <CommonAlertDialogAction>Drop table</CommonAlertDialogAction>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
