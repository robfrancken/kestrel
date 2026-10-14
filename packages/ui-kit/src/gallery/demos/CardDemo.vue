<script setup lang="ts">
import {
  CommonButton,
  CommonCard,
  CommonCardAction,
  CommonCardContent,
  CommonCardDescription,
  CommonCardFooter,
  CommonCardHeader,
  CommonCardTitle,
} from '#ui-kit/common';
</script>

<template>
  <CommonCard class="w-80">
    <CommonCardHeader>
      <CommonCardTitle>prod-eu</CommonCardTitle>
      <CommonCardDescription>PostgreSQL 17 · production</CommonCardDescription>
      <CommonCardAction><CommonButton variant="outline">Edit</CommonButton></CommonCardAction>
    </CommonCardHeader>
    <CommonCardContent>2 SSH hops · read-only</CommonCardContent>
    <CommonCardFooter><CommonButton>Connect</CommonButton></CommonCardFooter>
  </CommonCard>
</template>
