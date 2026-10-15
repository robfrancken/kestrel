<script setup lang="ts">
import { THEME_GROUPS, type ResolvedTheme, type ThemeGroup } from '@suite/contracts';
import { computed } from 'vue';

// A mini window in the design language (theming design §3, design-language design §2.2 and §3), for theme cards, shape
// cards and the import preview: the frame around an inset panel, a rail with the selected tile and its bar, text and
// syntax lines, a primary button and the production hairline. Drawn in `theme`'s colours, or in the current theme's
// when there is none; the colours reach the drawing as custom properties, never as literals. The radii are the
// shape's (rounded-* follow --suite-radius-*).
const props = defineProps<{ theme?: ResolvedTheme }>();

/** Each colour of the drawing (`--sw-<part>`) and the theme value it shows. */
const PARTS = {
  frame: ['tokens', 'sidebar'],
  panel: ['tokens', 'background'],
  line: ['tokens', 'border'],
  text: ['tokens', 'foreground'],
  'text-2': ['tokens', 'muted-foreground'],
  'text-3': ['tokens', 'text-3'],
  'accent-soft': ['tokens', 'accent-soft'],
  'accent-ring': ['tokens', 'accent-ring'],
  'selection-bar': ['tokens', 'selection-bar'],
  primary: ['tokens', 'primary'],
  keyword: ['editor', 'keyword'],
  string: ['editor', 'string'],
  function: ['editor', 'function'],
  production: ['env', 'production'],
} as const satisfies Record<string, readonly [ThemeGroup, string]>;

const colors = computed(() =>
  Object.fromEntries(
    Object.entries(PARTS).map(([part, [group, token]]) => [
      `--sw-${part}`,
      props.theme
        ? (props.theme[group] as Record<string, string>)[token]
        : `var(${THEME_GROUPS[group].prefix}${token})`,
    ]),
  ),
);
</script>

<template>
  <div
    class="relative flex aspect-[5/3] w-full gap-1 overflow-hidden rounded-lg border border-(--sw-line) bg-(--sw-frame) p-1 pt-1.5"
    :style="colors"
    data-swatch
    aria-hidden="true"
  >
    <span class="absolute inset-x-0 top-0 h-0.5 bg-(--sw-production)" />
    <div class="flex w-4 shrink-0 flex-col items-center gap-1.5 pt-0.5">
      <span class="relative size-3.5 rounded-sm border border-(--sw-accent-ring) bg-(--sw-accent-soft)">
        <span class="absolute top-0.5 -left-1 h-2 w-0.5 rounded-full bg-(--sw-selection-bar)" />
      </span>
      <span class="size-1.5 rounded-full bg-(--sw-text-3)" />
      <span class="size-1.5 rounded-full bg-(--sw-text-3)" />
    </div>
    <div
      class="flex min-w-0 flex-1 flex-col gap-1 rounded-lg border border-(--sw-line) bg-(--sw-panel) p-1.5"
    >
      <span class="h-1 w-10 rounded-full bg-(--sw-text)" />
      <span class="h-1 w-14 rounded-full bg-(--sw-text-2)" />
      <span class="flex gap-1"
        ><span class="h-1 w-4 rounded-full bg-(--sw-keyword)" /><span
          class="h-1 w-9 rounded-full bg-(--sw-string)"
      /></span>
      <span class="flex gap-1"
        ><span class="h-1 w-6 rounded-full bg-(--sw-function)" /><span
          class="h-1 w-5 rounded-full bg-(--sw-text-3)"
      /></span>
      <span class="flex gap-1 pl-2"
        ><span class="h-1 w-3 rounded-full bg-(--sw-keyword)" /><span
          class="h-1 w-7 rounded-full bg-(--sw-function)"
      /></span>
      <span class="mt-auto h-2.5 w-9 shrink-0 self-end rounded-md bg-(--sw-primary)" />
    </div>
  </div>
</template>
