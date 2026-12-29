<script setup lang="ts">
import { defineAsyncComponent, shallowRef, watch, type AsyncComponentLoader, type Component } from 'vue';

import LazyLoading from './LazyLoading.vue';

// Renders a feature's lazily loaded component (spec 03 §12: tab and panel components load on first use). With
// `placeholder` (a page or a tab), loading that takes longer than a moment shows the loading pattern instead of a blank
// panel (board PatLoading); smaller pieces (a sidebar item, a card) show nothing while they load.
const props = defineProps<{
  loader: AsyncComponentLoader;
  componentProps?: Record<string, unknown>;
  placeholder?: boolean;
}>();
const component = shallowRef<Component | null>(null);
const cache = new WeakMap<AsyncComponentLoader, Component>();
watch(
  () => props.loader,
  (loader) => {
    const found: Component =
      cache.get(loader) ??
      (defineAsyncComponent(
        props.placeholder ? { loader, loadingComponent: LazyLoading, delay: 200 } : loader,
      ) as Component);
    cache.set(loader, found);
    component.value = found;
  },
  { immediate: true },
);
</script>

<template>
  <component :is="component" v-if="component" v-bind="componentProps ?? {}" />
</template>
