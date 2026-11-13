<script setup lang="ts">
import { CommonProgressRing } from '#ui-kit/common/progress-ring';
</script>

<template>
  <div class="flex items-center gap-3">
    <CommonProgressRing :value="0" :max="7" aria-label="0 of 7" />
    <CommonProgressRing :value="3" :max="7" applet="review" aria-label="3 of 7" />
    <CommonProgressRing :value="7" :max="7" :size="44" aria-label="7 of 7" />
  </div>
</template>
