<script setup lang="ts">
import { CommonToggle } from '#ui-kit/common';
</script>

<template>
  <div class="flex gap-2">
    <CommonToggle aria-label="Word wrap">Wrap</CommonToggle>
    <CommonToggle variant="outline" :default-value="true" aria-label="Line numbers">Lines</CommonToggle>
  </div>
</template>
