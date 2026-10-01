<script setup lang="ts">
import { CommonButton, CommonHoverCard, CommonHoverCardContent, CommonHoverCardTrigger } from '../../common';
</script>

<template>
  <CommonHoverCard>
    <CommonHoverCardTrigger as-child
      ><CommonButton variant="link">@freetable</CommonButton></CommonHoverCardTrigger
    >
    <CommonHoverCardContent>A free database client for everyone.</CommonHoverCardContent>
  </CommonHoverCard>
</template>
