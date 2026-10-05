<script setup lang="ts">
import { defineAsyncComponent, shallowRef, watch, type AsyncComponentLoader, type Component } from 'vue';

// Renders a feature's lazily loaded component (spec 03 §12: tab and panel components load on first use).
const props = defineProps<{ loader: AsyncComponentLoader; componentProps?: Record<string, unknown> }>();
const component = shallowRef<Component | null>(null);
const cache = new WeakMap<AsyncComponentLoader, Component>();
watch(
  () => props.loader,
  (loader) => {
    const found: Component = cache.get(loader) ?? (defineAsyncComponent(loader) as Component);
    cache.set(loader, found);
    component.value = found;
  },
  { immediate: true },
);
</script>

<template>
  <component :is="component" v-if="component" v-bind="componentProps ?? {}" />
</template>
