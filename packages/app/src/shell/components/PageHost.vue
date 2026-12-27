<script setup lang="ts">
import type { PageDefinition } from '../types';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// A page in the main area (UI design pass §1.6): it covers Home or the applet, which stay as they were behind it, and
// fills the content panel. The page draws its own header, with its way back (`pages.back()`).
defineProps<{ page: PageDefinition; params: unknown }>();
</script>

<template>
  <div class="bg-background absolute inset-0 flex min-h-0 flex-col overflow-auto" data-testid="shell.page">
    <LazyFeatureComponent :key="page.id" :loader="page.component" :component-props="{ params }" placeholder />
  </div>
</template>
