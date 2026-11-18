<script setup lang="ts">
import { CommonLoadingRows } from '#ui-kit/common/loading-rows';
</script>

<template>
  <div class="max-w-[560px]">
    <CommonLoadingRows
      label="Loading tables"
      :rows="4"
      waiting-for="Still asking staging-shop for its tables…"
    />
  </div>
</template>
