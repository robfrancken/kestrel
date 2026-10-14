<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { themeDisplayName, type ThemeOption } from '../composables/themes';
import ThemeProblems from './ThemeProblems.vue';
import ThemeSwatch from './ThemeSwatch.vue';

// One theme as a card (theming design §3, §5; design-language D5): its mini window, its name and the radio that picks
// it; a custom theme also has a badge, its problems and Remove…. The card is surface-1 with the card radius of the
// current shape; the picked one has an accent-ring outline and a selection-bar marker.
const props = defineProps<{ option: ThemeOption }>();
const emit = defineEmits<{ remove: [option: ThemeOption] }>();
const i18n = useI18n();
const id = `theme-card-${useId()}`;
const name = computed(() => themeDisplayName(props.option.theme, i18n));
const custom = computed(() => props.option.source === 'custom');
const testid = (part: string) => `settings.themes.card.${props.option.id}.${part}`;
</script>

<template>
  <div
    class="group/card bg-card hover:bg-accent has-[[data-state=checked]]:outline-accent-ring relative flex w-44 flex-col gap-2 rounded-xl border p-2 has-[[data-state=checked]]:outline-2"
    data-theme-card
  >
    <span
      class="bg-selection-bar invisible absolute inset-x-4 -bottom-px h-0.5 rounded-full group-has-[[data-state=checked]]/card:visible"
      aria-hidden="true"
    />
    <label :for="id" class="flex cursor-pointer flex-col gap-2">
      <ThemeSwatch :theme="option.theme" />
      <span class="flex items-center gap-2 text-sm">
        <CommonRadioGroupItem
          :id="id"
          :value="option.id"
          :data-testid="`settings.themes.card.${option.id}`"
        />
        <span class="min-w-0 truncate">{{ name }}</span>
        <CommonBadge v-if="custom" variant="secondary" class="ml-auto">{{
          i18n.t('settings.themes.custom')
        }}</CommonBadge>
      </span>
    </label>
    <div v-if="custom" class="flex items-center justify-between gap-1">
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
  </div>
</template>
