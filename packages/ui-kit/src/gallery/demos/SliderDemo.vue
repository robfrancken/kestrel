<script setup lang="ts">
import { CommonSlider } from '#ui-kit/common';
</script>

<template>
  <CommonSlider :default-value="[40]" :max="100" :step="1" class="w-64" />
</template>
