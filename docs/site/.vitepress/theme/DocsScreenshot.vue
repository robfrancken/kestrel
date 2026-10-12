<script setup lang="ts">
import { useData, withBase } from 'vitepress';
import { computed } from 'vue';

// A screenshot in the reader's theme: public/screenshots/<name>-light.png or -dark.png, made by
// `pnpm docs:screenshots` against the mock core.
const props = defineProps<{ name: string; alt: string }>();
const { isDark } = useData();
const src = computed(() => withBase(`/screenshots/${props.name}-${isDark.value ? 'dark' : 'light'}.png`));
</script>

<template>
  <figure class="screenshot">
    <img :src="src" :alt="alt" loading="lazy" />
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
</style>
