<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { themeDisplayName, type ThemeOption } from '../composables/themes';
import SwatchCard from './SwatchCard.vue';
import ThemeProblems from './ThemeProblems.vue';

// One theme as a card (theming design §3, §5; design-language D5): its mini window, drawn from the theme's own values
// in the current shape, its name and the radio that picks it; a custom theme also has a badge, its problems and
// Delete theme…, which wrap onto two lines when they don't fit the card side by side (the hunt of 2026-11-17).
const props = defineProps<{ option: ThemeOption }>();
const emit = defineEmits<{ remove: [option: ThemeOption] }>();
const i18n = useI18n();
const name = computed(() => themeDisplayName(props.option.theme, i18n));
const custom = computed(() => props.option.source === 'custom');
const testid = (part: string) => `settings.themes.card.${props.option.id}.${part}`;
</script>

<template>
  <SwatchCard
    :value="option.id"
    :name="name"
    :testid="`settings.themes.card.${option.id}`"
    :theme="option.theme"
    data-theme-card
  >
    <template #badge>
      <CommonBadge v-if="custom" variant="secondary" class="ml-auto">{{
        i18n.t('settings.themes.custom')
      }}</CommonBadge>
    </template>
    <div v-if="custom" class="flex flex-wrap items-center justify-between gap-1">
      <CommonPopover v-if="option.problems.length > 0">
        <CommonPopoverTrigger as-child>
          <CommonButton
            variant="ghost"
            size="sm"
            class="text-warning h-6 px-1.5"
            :data-testid="testid('problems')"
          >
            {{ i18n.t('settings.themes.problemCount', { count: option.problems.length }) }}
          </CommonButton>
        </CommonPopoverTrigger>
        <CommonPopoverContent class="w-80" align="start">
          <ThemeProblems :problems="option.problems" />
        </CommonPopoverContent>
      </CommonPopover>
      <CommonButton
        variant="ghost"
        size="sm"
        class="ml-auto h-6 px-1.5"
        :data-testid="testid('remove')"
        @click="emit('remove', option)"
      >
        {{ i18n.t('settings.themes.remove.button') }}
      </CommonButton>
    </div>
  </SwatchCard>
</template>
