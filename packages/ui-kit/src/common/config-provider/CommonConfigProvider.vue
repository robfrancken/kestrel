<script setup lang="ts">
// Written by hand (WP 5.22 §3.7): reka-ui's ConfigProvider, so every reka-ui part inside (menus, popovers, sliders)
// reads in the interface language's direction. Only `dir` is offered; the app needs nothing else from it.
import { ConfigProvider, type Direction } from 'reka-ui';

defineOptions({ name: 'CommonConfigProvider' });
withDefaults(defineProps<{ dir?: Direction }>(), { dir: 'ltr' });
</script>

<template>
  <ConfigProvider :dir="dir">
    <slot />
  </ConfigProvider>
</template>
