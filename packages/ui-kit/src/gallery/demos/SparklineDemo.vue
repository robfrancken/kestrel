<script setup lang="ts">
import { CommonSparkline } from '#ui-kit/common/sparkline';
</script>

<template>
  <div class="flex items-center gap-4">
    <CommonSparkline :values="[4, 6, 5, 9, 7, 11, 10]" applet="sites" />
    <CommonSparkline :values="[9, 7, 8, 4, 5, 2]" tone="danger" :width="96" :height="24" />
  </div>
</template>
