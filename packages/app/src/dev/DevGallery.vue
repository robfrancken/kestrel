<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

// `#/dev/ui` (WP 0.4 item 19, spec 03 §2.4): every Common* component, for screenshots. Dev builds only.
const UiGallery = defineAsyncComponent(() => import('@suite/ui-kit/gallery').then((m) => m.UiGallery));
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto" data-testid="dev.gallery">
    <UiGallery />
  </div>
</template>
