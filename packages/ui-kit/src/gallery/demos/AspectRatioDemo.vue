<script setup lang="ts">
import { CommonAspectRatio } from '#ui-kit/common';
</script>

<template>
  <div class="w-48">
    <CommonAspectRatio :ratio="16 / 9" class="bg-muted flex items-center justify-center rounded-md"
      >16 : 9</CommonAspectRatio
    >
  </div>
</template>
