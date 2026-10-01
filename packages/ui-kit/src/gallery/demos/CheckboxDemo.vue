<script setup lang="ts">
import { CommonCheckbox, CommonLabel } from '../../common';
</script>

<template>
  <div class="flex items-center gap-2">
    <CommonCheckbox id="gallery-checkbox" :default-value="true" />
    <CommonLabel for="gallery-checkbox">Stop on error</CommonLabel>
  </div>
</template>
