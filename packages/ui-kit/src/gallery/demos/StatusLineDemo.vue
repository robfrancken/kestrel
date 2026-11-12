<script setup lang="ts">
import { CommonStatusLine } from '#ui-kit/common/status-line';
</script>

<template>
  <div class="flex flex-col gap-2">
    <CommonStatusLine tone="success">Running at shop.localhost:8180</CommonStatusLine>
    <CommonStatusLine tone="warning">Two changes wait for review</CommonStatusLine>
    <CommonStatusLine tone="danger">The last deploy failed 4 minutes ago</CommonStatusLine>
    <CommonStatusLine>Stopped</CommonStatusLine>
  </div>
</template>
