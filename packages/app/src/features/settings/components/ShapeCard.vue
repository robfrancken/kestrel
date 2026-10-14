<script setup lang="ts">
import { CommonRadioGroupItem } from '@suite/ui-kit';
import { shapeVariables, type Shape } from '@suite/ui-kit/themes';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import ThemeSwatch from './ThemeSwatch.vue';

// One shape as a card (design-language design DL4, §2.3; D5 reads "theme cards show both shapes" as a Crisp and a Soft
// card above the theme cards): the mini window in the current theme, drawn with that shape's radii whatever the
// current shape is, its name and the radio that picks it. The card's chrome is a theme card's (ThemeCard.vue).
const props = defineProps<{ shape: Shape }>();
const { t } = useI18n();
const id = `shape-card-${useId()}`;
const radii = computed(() => shapeVariables(props.shape));
</script>

<template>
  <div
    class="group/card bg-card hover:bg-accent has-[[data-state=checked]]:outline-accent-ring relative flex w-44 flex-col gap-2 rounded-xl border p-2 has-[[data-state=checked]]:outline-2"
    :style="radii"
    data-shape-card
  >
    <span
      class="bg-selection-bar invisible absolute inset-x-4 -bottom-px h-0.5 rounded-full group-has-[[data-state=checked]]/card:visible"
      aria-hidden="true"
    />
    <label :for="id" class="flex cursor-pointer flex-col gap-2">
      <ThemeSwatch />
      <span class="flex items-center gap-2 text-sm">
        <CommonRadioGroupItem :id="id" :value="shape" :data-testid="`settings.shape.${shape}`" />
        <span>{{ t(`settings.shape.${shape}`) }}</span>
      </span>
    </label>
  </div>
</template>
