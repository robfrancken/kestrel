<script setup lang="ts">
import type { SettingKey, ThemeKind } from '@suite/contracts';
import { CommonRadioGroup } from '@suite/ui-kit';
import { computed } from 'vue';

import { searchSettings, useSettingText } from '../composables/search';
import { useSetting } from '../composables/setting';
import { useSettingsUi } from '../composables/state';
import { useThemeOptions } from '../composables/themes';
import { generalSection } from '../sections/general';
import SettingRow from './controls/SettingRow.vue';
import ThemeCard from './ThemeCard.vue';

// General (WP 2.7 item 3) with the theme cards (theming design §3, §10): the light and dark picks follow the
// system/light/dark control. While searching, only the matching rows show, and the cards with the theme row.
const ui = useSettingsUi();
const text = useSettingText();
const options = useThemeOptions();

const keys = computed<SettingKey[]>(
  () => searchSettings([generalSection], ui.query.value, text)[0]?.keys ?? [],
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
</script>

<template>
  <div class="flex flex-col gap-4">
    <template v-for="key in keys" :key="key">
      <SettingRow :setting-key="key" />
      <template v-if="key === 'appearance.theme'">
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
            <ThemeCard v-for="option in group.options.value" :key="option.id" :theme="option.theme" />
          </CommonRadioGroup>
        </div>
      </template>
    </template>
  </div>
</template>
