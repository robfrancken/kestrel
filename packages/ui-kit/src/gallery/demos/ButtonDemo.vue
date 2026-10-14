<script setup lang="ts">
import { RefreshCwIcon } from '@lucide/vue';

import { CommonButton } from '#ui-kit/common';
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <CommonButton>Run</CommonButton>
    <CommonButton variant="secondary">Format</CommonButton>
    <CommonButton variant="outline">Explain</CommonButton>
    <CommonButton variant="ghost">Cancel</CommonButton>
    <CommonButton variant="destructive">Delete 3 rows</CommonButton>
    <CommonButton variant="link">Learn more</CommonButton>
    <CommonButton size="default">Default size</CommonButton>
    <CommonButton size="icon" aria-label="Refresh"><RefreshCwIcon /></CommonButton>
  </div>
</template>
