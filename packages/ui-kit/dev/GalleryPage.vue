<script setup lang="ts">
// The gallery dev page (WP 0.3 item 9). ?theme=dark and ?density=comfortable set the starting state.
import { ref, watchEffect } from 'vue';

import { CommonToggleGroup, CommonToggleGroupItem } from '../src';
import { UiGallery } from '../src/gallery';

const params = new URLSearchParams(window.location.search);
const theme = ref(params.get('theme') === 'dark' ? 'dark' : 'light');
const density = ref(params.get('density') === 'comfortable' ? 'comfortable' : 'compact');

watchEffect(() => {
  document.documentElement.classList.toggle('dark', theme.value === 'dark');
  document.documentElement.dataset['density'] = density.value;
});
</script>

<template>
  <header class="bg-background sticky top-0 z-50 flex items-center gap-4 border-b p-3">
    <h1 class="font-medium">FreeTable UI gallery</h1>
    <CommonToggleGroup v-model="theme" type="single" variant="outline" data-testid="gallery.theme">
      <CommonToggleGroupItem value="light">Light</CommonToggleGroupItem>
      <CommonToggleGroupItem value="dark">Dark</CommonToggleGroupItem>
    </CommonToggleGroup>
    <CommonToggleGroup v-model="density" type="single" variant="outline" data-testid="gallery.density">
      <CommonToggleGroupItem value="compact">Compact</CommonToggleGroupItem>
      <CommonToggleGroupItem value="comfortable">Comfortable</CommonToggleGroupItem>
    </CommonToggleGroup>
  </header>
  <UiGallery />
</template>
