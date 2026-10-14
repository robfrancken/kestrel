<script setup lang="ts">
import { CommonScrollArea, CommonScrollBar } from '#ui-kit/common';
</script>

<template>
  <CommonScrollArea class="h-24 w-64 rounded-md border">
    <div class="flex w-max gap-2 p-2">
      <span v-for="n in 20" :key="n" class="bg-muted rounded px-2">table_{{ n }}</span>
    </div>
    <CommonScrollBar orientation="horizontal" />
  </CommonScrollArea>
</template>
