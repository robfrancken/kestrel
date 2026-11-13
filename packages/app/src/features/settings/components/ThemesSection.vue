<script setup lang="ts">
import type { SettingKey, ThemeKind } from '@suite/contracts';
import { CommonRadioGroup, CommonSettingRow } from '@suite/ui-kit';
import { SHAPE_RADII, type Shape } from '@suite/ui-kit/themes';
import { computed } from 'vue';

import { useGroupHeadings } from '../composables/headings';
import { searchSettings, useSettingText } from '../composables/search';
import { useSetting } from '../composables/setting';
import { useSettingsUi } from '../composables/state';
import { useThemeActions } from '../composables/theme-actions';
import { useThemeOptions } from '../composables/themes';
import { appearanceSection } from '../sections/appearance';
import SettingRow from './controls/SettingRow.vue';
import GroupHeading from './GroupHeading.vue';
import ImportThemeDialog from './ImportThemeDialog.vue';
import ShapeCard from './ShapeCard.vue';
import ThemeActions from './ThemeActions.vue';
import ThemeCard from './ThemeCard.vue';

// Appearance (WP 2.7 item 3, moved from General by D4) with the theme cards (theming design §3, §5, §10): the light and dark picks follow the
// system/light/dark control, custom themes sit with the built-ins of their kind, and the custom-theme actions follow.
// Design-language D5: the shape setting is a Crisp and a Soft card. UI-13 (board SetAppearance): the theme cards follow
// the theme row under "Theme", then "Layout" (corners, density, text size) and "Motion". While searching, only the
// matching rows show, with no headings, the theme cards with the theme row and the shape cards with the shape one.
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
const groupHeading = useGroupHeadings(
  () => appearanceSection,
  () => ui.query.value.trim() !== '',
);
</script>

<template>
  <div class="flex flex-col">
    <template v-for="key in keys" :key="key">
      <GroupHeading
        v-if="groupHeading(key)"
        :text="groupHeading(key) ?? ''"
        :data-testid="`settings.section.appearance.heading.${key}`"
      />
      <CommonSettingRow
        v-if="key === 'appearance.shape'"
        stacked
        :label="text.label(key)"
        :help="text.description(key)"
        :data-setting-key="key"
        data-testid="settings.shape"
      >
        <template #default="{ labelId, describedBy }">
          <CommonRadioGroup
            class="flex flex-wrap gap-3"
            orientation="horizontal"
            :aria-labelledby="labelId"
            :aria-describedby="describedBy"
            :model-value="String(shape.value.value)"
            @update:model-value="(value) => void shape.apply(value)"
          >
            <ShapeCard v-for="option in SHAPES" :key="option" :shape="option" />
          </CommonRadioGroup>
        </template>
      </CommonSettingRow>
      <SettingRow v-else :setting-key="key" />
      <template v-if="key === 'appearance.theme'">
        <CommonSettingRow
          v-for="group in groups"
          :key="group.kind"
          stacked
          :label="text.label(group.key)"
          :help="text.description(group.key)"
          :data-setting-key="group.key"
          :data-testid="`settings.themes.${group.kind}`"
        >
          <template #default="{ labelId, describedBy }">
            <CommonRadioGroup
              class="flex flex-wrap gap-3"
              orientation="horizontal"
              :aria-labelledby="labelId"
              :aria-describedby="describedBy"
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
          </template>
        </CommonSettingRow>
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
