<script setup lang="ts">
import { shapeVariables, type Shape } from '@suite/ui-kit/themes';
import { useI18n } from 'vue-i18n';

import SwatchCard from './SwatchCard.vue';

// One shape as a card (design-language design DL4, §2.3; D5 reads "theme cards show both shapes" as a Crisp and a Soft
// card above the theme cards): the mini window in the current theme, drawn with that shape's radii whatever the
// current shape is, its name and the radio that picks it.
defineProps<{ shape: Shape }>();
const { t } = useI18n();
</script>

<template>
  <SwatchCard
    :value="shape"
    :name="t(`settings.shape.${shape}`)"
    :testid="`settings.shape.${shape}`"
    :style="shapeVariables(shape)"
    data-shape-card
  />
</template>
