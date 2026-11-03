<script setup lang="ts">
import { useData, withBase } from 'vitepress';
import { computed } from 'vue';

// A screenshot in the reader's theme: public/screenshots/<name>-light.png or -dark.png, made by
// `pnpm docs:screenshots` against the mock core. The caption names the screen the way the app does, so a reader can
// tell which screen the instructions beside it are about. A light-only screenshot (a secondary shot the script takes in
// one theme, to keep the site small; Scene.lightOnly) shows its light picture in both themes.
const props = defineProps<{ name: string; alt: string; caption?: string; lightOnly?: boolean }>();
const { isDark } = useData();
const src = computed(() =>
  withBase(`/screenshots/${props.name}-${isDark.value && !props.lightOnly ? 'dark' : 'light'}.png`),
);
</script>

<template>
  <figure class="screenshot">
    <img :src="src" :alt="alt" loading="lazy" />
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>

<style scoped>
.screenshot {
  margin: 16px 0;
}
.screenshot img {
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
}
.screenshot figcaption {
  margin-top: 6px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  text-align: center;
}
</style>
