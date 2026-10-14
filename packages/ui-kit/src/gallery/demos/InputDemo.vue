<script setup lang="ts">
import { CommonInput } from '#ui-kit/common';
</script>

<template>
  <div class="flex w-80 flex-col gap-2">
    <CommonInput placeholder="Filter rows" />
    <CommonInput disabled placeholder="Disabled" />
  </div>
</template>
