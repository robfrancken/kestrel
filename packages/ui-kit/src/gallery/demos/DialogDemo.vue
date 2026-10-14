<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogClose,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogOverlay,
  CommonDialogScrollContent,
  CommonDialogTitle,
  CommonDialogTrigger,
} from '#ui-kit/common';
</script>

<template>
  <div class="flex gap-2">
    <CommonDialog>
      <CommonDialogTrigger as-child
        ><CommonButton variant="outline">Edit connection…</CommonButton></CommonDialogTrigger
      >
      <CommonDialogContent>
        <CommonDialogHeader>
          <CommonDialogTitle>Edit connection</CommonDialogTitle>
          <CommonDialogDescription>Changes apply the next time you connect.</CommonDialogDescription>
        </CommonDialogHeader>
        <CommonDialogFooter
          ><CommonDialogClose as-child
            ><CommonButton>Save</CommonButton></CommonDialogClose
          ></CommonDialogFooter
        >
      </CommonDialogContent>
    </CommonDialog>
    <CommonDialog>
      <CommonDialogTrigger as-child
        ><CommonButton variant="outline">Long dialog…</CommonButton></CommonDialogTrigger
      >
      <CommonDialogScrollContent
        ><CommonDialogTitle>Release notes</CommonDialogTitle></CommonDialogScrollContent
      >
    </CommonDialog>
    <CommonDialog :open="false"><CommonDialogOverlay /></CommonDialog>
  </div>
</template>
