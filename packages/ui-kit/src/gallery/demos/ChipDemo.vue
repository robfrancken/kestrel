<script setup lang="ts">
import { CommonChip } from '#ui-kit/common/chip';
</script>

<template>
  <div class="flex flex-wrap gap-1.5">
    <CommonChip>staging-shop</CommonChip>
    <CommonChip>read-only</CommonChip>
    <CommonChip mono>shop.localhost</CommonChip>
    <CommonChip mono>a1b2c3d</CommonChip>
  </div>
</template>
