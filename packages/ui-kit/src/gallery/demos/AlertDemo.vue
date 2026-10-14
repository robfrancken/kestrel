<script setup lang="ts">
import { CommonAlert, CommonAlertDescription, CommonAlertTitle } from '#ui-kit/common';
</script>

<template>
  <div class="flex w-96 flex-col gap-2">
    <CommonAlert>
      <CommonAlertTitle>Read-only session</CommonAlertTitle>
      <CommonAlertDescription>Writes are blocked on this connection.</CommonAlertDescription>
    </CommonAlert>
    <CommonAlert variant="destructive">
      <CommonAlertTitle>Connection lost</CommonAlertTitle>
      <CommonAlertDescription>The transaction was rolled back.</CommonAlertDescription>
    </CommonAlert>
  </div>
</template>
