<script setup lang="ts">
import { CommonToggleGroup, CommonToggleGroupItem } from '#ui-kit/common';
</script>

<template>
  <CommonToggleGroup type="single" default-value="compact" variant="outline">
    <CommonToggleGroupItem value="compact">Compact</CommonToggleGroupItem>
    <CommonToggleGroupItem value="comfortable">Comfortable</CommonToggleGroupItem>
  </CommonToggleGroup>
</template>
