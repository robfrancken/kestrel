<script setup lang="ts">
import { GALLERY_DEMOS } from './demos';
</script>

<template>
  <main class="flex flex-col gap-8 p-6" data-testid="gallery.ready">
    <section
      v-for="demo in GALLERY_DEMOS"
      :key="demo.id"
      :data-testid="`gallery.${demo.id}`"
      class="flex flex-col gap-3"
    >
      <h2 class="text-muted-foreground font-mono text-xs">{{ demo.id }}</h2>
      <component :is="demo.component" />
    </section>
  </main>
</template>
