<script setup lang="ts">
// The gallery dev page (WP 0.3 item 9). ?theme=<built-in theme id>, ?density=comfortable and ?shape=soft set the
// starting state, as the app's settings do (design-language design §2.3, §2.4: data-shape, data-reduced-motion);
// the theme select applies any of the thirteen built-ins the way the app does (theming design §3). ?probe=1 applies a
// probe theme in which every token is magenta, so a colour that doesn't come from a token stands out
// (test/raw-colors.e2e.ts). The applet accents count as tokens too (UI design pass, principle 8): the same in every
// theme, so no theme sets them, but the probe paints them magenta like the rest.
import { EDITOR_TOKENS, ENV_TOKENS, GRID_TOKENS, UI_TOKENS, type ResolvedTheme } from '@suite/contracts';
import { ref, watchEffect } from 'vue';

import {
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonToggle,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '../src';
import { UiGallery } from '../src/gallery';
import { ACCENTED_APPLETS } from '../src/lib/accents';
import { applyThemeToElement, BUILTIN_THEMES, isBuiltinThemeId } from '../src/themes';

const params = new URLSearchParams(window.location.search);
const requested = params.get('theme') ?? '';
const theme = ref(isBuiltinThemeId(requested) ? requested : 'graphite-light');
const density = ref(params.get('density') === 'comfortable' ? 'comfortable' : 'compact');
const shape = ref(params.get('shape') === 'soft' ? 'soft' : 'crisp');
const reducedMotion = ref(false);
const themes = Object.values(BUILTIN_THEMES);

/** Every token of every group magenta, in the starting theme's kind. */
const PROBE = '#d946ef';
const magenta = <Key extends string>(keys: readonly Key[]) =>
  Object.fromEntries(keys.map((key) => [key, PROBE])) as Record<Key, string>;
const probe: ResolvedTheme | null =
  params.get('probe') === '1'
    ? {
        id: 'custom:probe',
        name: 'Probe',
        kind: BUILTIN_THEMES[theme.value].kind,
        tokens: magenta(UI_TOKENS),
        editor: magenta(EDITOR_TOKENS),
        grid: magenta(GRID_TOKENS),
        env: magenta(ENV_TOKENS),
      }
    : null;

watchEffect(() => {
  applyThemeToElement(document.documentElement, probe ?? BUILTIN_THEMES[theme.value]);
  if (probe)
    for (const applet of ACCENTED_APPLETS)
      document.documentElement.style.setProperty(`--applet-${applet}`, PROBE);
  document.documentElement.dataset['density'] = density.value;
  document.documentElement.dataset['shape'] = shape.value;
  document.documentElement.toggleAttribute('data-reduced-motion', reducedMotion.value);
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
    <CommonToggleGroup v-model="shape" type="single" variant="outline" data-testid="gallery.shape">
      <CommonToggleGroupItem value="crisp" data-testid="gallery.shape.crisp">Crisp</CommonToggleGroupItem>
      <CommonToggleGroupItem value="soft" data-testid="gallery.shape.soft">Soft</CommonToggleGroupItem>
    </CommonToggleGroup>
    <CommonToggle v-model="reducedMotion" variant="outline" data-testid="gallery.reducedMotion">
      Reduce motion
    </CommonToggle>
  </header>
  <UiGallery />
</template>
