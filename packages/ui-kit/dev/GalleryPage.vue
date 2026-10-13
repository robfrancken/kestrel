<script setup lang="ts">
// The gallery dev page (WP 0.3 item 9). ?theme=<built-in theme id> and ?density=comfortable set the starting state;
// the theme select applies any of the eight built-ins the way the app does (theming design §3).
import { ref, watchEffect } from 'vue';

import {
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '../src';
import { UiGallery } from '../src/gallery';
import { applyThemeToElement, BUILTIN_THEMES, isBuiltinThemeId } from '../src/themes';

const params = new URLSearchParams(window.location.search);
const requested = params.get('theme') ?? '';
const theme = ref(isBuiltinThemeId(requested) ? requested : 'light');
const density = ref(params.get('density') === 'comfortable' ? 'comfortable' : 'compact');
const themes = Object.values(BUILTIN_THEMES);

watchEffect(() => {
  applyThemeToElement(document.documentElement, BUILTIN_THEMES[theme.value]);
  document.documentElement.dataset['density'] = density.value;
});
</script>

<template>
  <header class="bg-background sticky top-0 z-50 flex items-center gap-4 border-b p-3">
    <h1 class="font-medium">UI gallery</h1>
    <CommonNativeSelect v-model="theme" aria-label="Theme" data-testid="gallery.theme">
      <CommonNativeSelectOption v-for="option in themes" :key="option.id" :value="option.id">
        {{ option.name }}
      </CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonToggleGroup v-model="density" type="single" variant="outline" data-testid="gallery.density">
      <CommonToggleGroupItem value="compact">Compact</CommonToggleGroupItem>
      <CommonToggleGroupItem value="comfortable">Comfortable</CommonToggleGroupItem>
    </CommonToggleGroup>
  </header>
  <UiGallery />
</template>
