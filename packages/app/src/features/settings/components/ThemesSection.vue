<script setup lang="ts">
import type { SettingKey, ThemeKind } from '@suite/contracts';
import { CommonRadioGroup } from '@suite/ui-kit';
import { SHAPE_RADII, type Shape } from '@suite/ui-kit/themes';
import { computed } from 'vue';

import { searchSettings, useSettingText } from '../composables/search';
import { useSetting } from '../composables/setting';
import { useSettingsUi } from '../composables/state';
import { useThemeActions } from '../composables/theme-actions';
import { useThemeOptions } from '../composables/themes';
import { appearanceSection } from '../sections/appearance';
import SettingRow from './controls/SettingRow.vue';
import ImportThemeDialog from './ImportThemeDialog.vue';
import ShapeCard from './ShapeCard.vue';
import ThemeActions from './ThemeActions.vue';
import ThemeCard from './ThemeCard.vue';

// Appearance (WP 2.7 item 3, moved from General by D4) with the theme cards (theming design §3, §5, §10): the light and dark picks follow the
// system/light/dark control, custom themes sit with the built-ins of their kind, and the custom-theme actions follow.
// Design-language D5: the shape setting is a Crisp and a Soft card between the theme row and the theme cards. While
// searching, only the matching rows show, the theme cards with the theme row and the shape cards with the shape one.
const ui = useSettingsUi();
const text = useSettingText();
const options = useThemeOptions();
const actions = useThemeActions();

const keys = computed<SettingKey[]>(
  () => searchSettings([appearanceSection], ui.query.value, text)[0]?.keys ?? [],
);

const GROUPS = [
  { kind: 'light', key: 'appearance.lightTheme' },
  { kind: 'dark', key: 'appearance.darkTheme' },
] as const satisfies readonly { kind: ThemeKind; key: SettingKey }[];
const groups = GROUPS.map((group) => ({
  ...group,
  setting: useSetting(group.key),
  options: options[group.kind],
}));

const SHAPES = Object.keys(SHAPE_RADII) as Shape[];
const shape = useSetting('appearance.shape');
/**
 * The row the theme cards follow: the shape cards when both show (appearanceSection lists them right after the theme
 * row), else the theme row; none when the search leaves the theme row out.
 */
const cardsAfter = computed<SettingKey | null>(() => {
  if (!keys.value.includes('appearance.theme')) return null;
  return keys.value.includes('appearance.shape') ? 'appearance.shape' : 'appearance.theme';
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <template v-for="key in keys" :key="key">
      <div
        v-if="key === 'appearance.shape'"
        class="flex flex-col gap-2 border-b pb-4"
        :data-setting-key="key"
        data-testid="settings.shape"
      >
        <span id="settings-shape" class="text-sm font-medium">{{ text.label(key) }}</span>
        <p class="text-muted-foreground text-xs">{{ text.description(key) }}</p>
        <CommonRadioGroup
          class="flex flex-wrap gap-3"
          orientation="horizontal"
          aria-labelledby="settings-shape"
          :model-value="String(shape.value.value)"
          @update:model-value="(value) => void shape.apply(value)"
        >
          <ShapeCard v-for="option in SHAPES" :key="option" :shape="option" />
        </CommonRadioGroup>
      </div>
      <SettingRow v-else :setting-key="key" />
      <template v-if="key === cardsAfter">
        <div
          v-for="group in groups"
          :key="group.kind"
          class="flex flex-col gap-2 border-b pb-4"
          :data-setting-key="group.key"
          :data-testid="`settings.themes.${group.kind}`"
        >
          <span :id="`settings-themes-${group.kind}`" class="text-sm font-medium">{{
            text.label(group.key)
          }}</span>
          <p class="text-muted-foreground text-xs">{{ text.description(group.key) }}</p>
          <CommonRadioGroup
            class="flex flex-wrap gap-3"
            orientation="horizontal"
            :aria-labelledby="`settings-themes-${group.kind}`"
            :model-value="String(group.setting.value.value)"
            @update:model-value="(id) => void group.setting.apply(id)"
          >
            <ThemeCard
              v-for="option in group.options.value"
              :key="option.id"
              :option="option"
              @remove="(removed) => void actions.remove(removed)"
            />
          </CommonRadioGroup>
        </div>
        <ThemeActions :actions="actions" />
      </template>
    </template>
    <ImportThemeDialog
      v-if="actions.draft.value"
      :key="actions.draft.value.path"
      :draft="actions.draft.value"
      @close="actions.draft.value = null"
    />
  </div>
</template>
