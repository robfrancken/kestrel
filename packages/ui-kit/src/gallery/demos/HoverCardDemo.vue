<script setup lang="ts">
import {
  CommonButton,
  CommonHoverCard,
  CommonHoverCardContent,
  CommonHoverCardTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonHoverCard>
    <CommonHoverCardTrigger as-child
      ><CommonButton variant="link">@suite</CommonButton></CommonHoverCardTrigger
    >
    <CommonHoverCardContent>A free database client for everyone.</CommonHoverCardContent>
  </CommonHoverCard>
</template>
