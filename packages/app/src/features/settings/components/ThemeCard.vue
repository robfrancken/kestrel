<script setup lang="ts">
import type { ResolvedTheme } from '@suite/contracts';
import { CommonRadioGroupItem } from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

// One theme as a card (theming design §3): a mini window drawn in the theme's own colours, its name, and the radio
// that picks it. The colours reach the drawing as custom properties from the theme's values, never as literals.
const props = defineProps<{ theme: ResolvedTheme }>();
const i18n = useI18n();
const id = `theme-card-${useId()}`;
const nameKey = computed(() => `settings.themes.name.${props.theme.id}`);
// Built-ins have a translated name; a custom theme (theming T3) shows its own.
const name = computed(() => (i18n.te(nameKey.value) ? i18n.t(nameKey.value) : props.theme.name));

const swatches = computed(() => ({
  '--card-bg': props.theme.tokens.background,
  '--card-fg': props.theme.tokens.foreground,
  '--card-border': props.theme.tokens.border,
  '--card-sidebar': props.theme.tokens.sidebar,
  '--card-sidebar-fg': props.theme.tokens['sidebar-foreground'],
  '--card-muted': props.theme.tokens['muted-foreground'],
  '--card-primary': props.theme.tokens.primary,
  '--card-keyword': props.theme.editor.keyword,
  '--card-string': props.theme.editor.string,
  '--card-function': props.theme.editor.function,
  '--card-comment': props.theme.editor.comment,
  '--card-env': props.theme.env.production,
}));
</script>

<template>
  <label
    :for="id"
    class="has-[[data-state=checked]]:border-primary hover:bg-accent/50 flex w-40 cursor-pointer flex-col gap-2 rounded-lg border p-2"
  >
    <div
      class="flex h-20 overflow-hidden rounded-md border border-(--card-border) bg-(--card-bg)"
      :style="swatches"
      aria-hidden="true"
    >
      <div class="flex w-9 flex-col gap-1 bg-(--card-sidebar) p-1.5">
        <span class="h-1 w-5 rounded-full bg-(--card-sidebar-fg) opacity-60" />
        <span class="h-1 w-4 rounded-full bg-(--card-sidebar-fg) opacity-60" />
        <span class="h-1 w-6 rounded-full bg-(--card-sidebar-fg) opacity-60" />
      </div>
      <div class="flex flex-1 flex-col gap-1 p-1.5">
        <div class="flex items-center justify-between">
          <span class="h-1.5 w-6 rounded-full bg-(--card-primary)" />
          <span class="h-1.5 w-5 rounded-full bg-(--card-env)" />
        </div>
        <span class="flex gap-1"
          ><span class="h-1 w-5 rounded-full bg-(--card-keyword)" /><span
            class="h-1 w-8 rounded-full bg-(--card-fg)"
        /></span>
        <span class="flex gap-1"
          ><span class="h-1 w-3 rounded-full bg-(--card-function)" /><span
            class="h-1 w-9 rounded-full bg-(--card-string)"
        /></span>
        <span class="h-1 w-10 rounded-full bg-(--card-comment)" />
        <span class="h-1 w-7 rounded-full bg-(--card-muted)" />
      </div>
    </div>
    <span class="flex items-center gap-2 text-sm">
      <CommonRadioGroupItem :id="id" :value="theme.id" :data-testid="`settings.themes.card.${theme.id}`" />
      {{ name }}
    </span>
  </label>
</template>
