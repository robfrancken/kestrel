<script setup lang="ts">
import {
  CommonCarousel,
  CommonCarouselContent,
  CommonCarouselItem,
  CommonCarouselNext,
  CommonCarouselPrevious,
} from '#ui-kit/common';
</script>

<template>
  <CommonCarousel class="mx-12 w-48">
    <CommonCarouselContent>
      <CommonCarouselItem v-for="n in 3" :key="n">
        <div class="bg-muted flex h-20 items-center justify-center rounded-md">Slide {{ n }}</div>
      </CommonCarouselItem>
    </CommonCarouselContent>
    <CommonCarouselPrevious />
    <CommonCarouselNext />
  </CommonCarousel>
</template>
