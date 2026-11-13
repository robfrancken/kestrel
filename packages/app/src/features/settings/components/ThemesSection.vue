<script setup lang="ts">
import type { SettingKey, ThemeKind } from '@suite/contracts';
import { CommonCard, CommonIconTile, CommonRadioGroup, CommonSettingRow } from '@suite/ui-kit';
import { SHAPE_RADII, type Shape } from '@suite/ui-kit/themes';
import { computed } from 'vue';

import { groupKeys, useGroupHeadings } from '../composables/headings';
import { groupIcon, rowIcon } from '../composables/icons';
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
// Settings v2 (board SetAppearance): each group is a card, with its icon, and each row leads with its tile.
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
const cards = computed(() => groupKeys(keys.value, groupHeading));
</script>

<template>
  <div class="flex flex-col gap-4">
    <CommonCard
      v-for="card in cards"
      :key="card.start"
      class="gap-0 px-4 py-1"
      :data-testid="`settings.section.appearance.group.${card.start}`"
    >
      <GroupHeading
        v-if="card.heading"
        :text="card.heading"
        :icon="groupIcon(appearanceSection.headings?.[card.start] ?? '')"
        :data-testid="`settings.section.appearance.heading.${card.start}`"
      />
      <template v-for="key in card.keys" :key="key">
        <CommonSettingRow
          v-if="key === 'appearance.shape'"
          stacked
          :label="text.label(key)"
          :help="text.description(key)"
          :data-setting-key="key"
          data-testid="settings.shape"
        >
          <template #lead>
            <CommonIconTile :size="30"><component :is="rowIcon(key)" aria-hidden="true" /></CommonIconTile>
          </template>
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
        <SettingRow v-else :setting-key="key" :icon="rowIcon(key)" />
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
    </CommonCard>
    <ImportThemeDialog
      v-if="actions.draft.value"
      :key="actions.draft.value.path"
      :draft="actions.draft.value"
      @close="actions.draft.value = null"
    />
  </div>
</template>
