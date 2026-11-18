<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useSettingText } from '../composables/search';
import { themeDisplayName, useThemeOptions } from '../composables/themes';
import type { SettingKey, ThemeKind } from '@suite/contracts';
import type { ImportChange } from '../composables/export-import';

// The second step of a settings import (UI clarity audit item 22): every value the file would change, old and new,
// with the safety settings flagged and listed first. Nothing is applied until Apply. The file name, the field paths
// and the values come from the file, so bidi and other control characters show as escapes (visibleControls). Below
// the table, the settings specific to each computer that the file would have changed, by name: never imported. Each
// setting goes by its label away from its page, and a theme by its name, as its card shows it (hunt 5, F16).
defineProps<{ file: string; changes: ImportChange[]; skipped: SettingKey[] }>();
const emit = defineEmits<{ apply: []; cancel: [] }>();
const i18n = useI18n();
const { t } = i18n;
const text = useSettingText();
const themes = useThemeOptions();
const THEME_SETTINGS: Partial<Record<SettingKey, ThemeKind>> = {
  'appearance.lightTheme': 'light',
  'appearance.darkTheme': 'dark',
};

/**
 * A value as text: a theme by its name, a plain string as it is, anything else as JSON, a missing field as a dash. A
 * theme this computer doesn't have keeps its id.
 */
const shown = (key: SettingKey, value: unknown): string => {
  if (value === undefined) return t('settings.import.preview.none');
  const kind = THEME_SETTINGS[key];
  const theme = kind && themes[kind].value.find((option) => option.id === value);
  if (theme) return themeDisplayName(theme.theme, i18n);
  return visibleControls(typeof value === 'string' && value !== '' ? value : JSON.stringify(value));
};
const id = (change: ImportChange): string =>
  change.path === '' ? change.key : `${change.key}.${change.path}`;
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('cancel')">
    <CommonDialogContent
      class="max-h-[85vh] overflow-auto sm:max-w-2xl"
      data-testid="settings.import.preview"
    >
      <CommonDialogHeader>
        <CommonDialogTitle class="text-title">{{
          t('settings.import.preview.title', { file: visibleControls(file) })
        }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('settings.import.preview.description', { count: changes.length }, changes.length)
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <CommonTable>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('settings.import.preview.setting') }}</CommonTableHead>
            <CommonTableHead>{{ t('settings.import.preview.before') }}</CommonTableHead>
            <CommonTableHead>{{ t('settings.import.preview.after') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="change in changes"
            :key="id(change)"
            class="align-top"
            :data-testid="`settings.import.change.${id(change)}`"
          >
            <CommonTableCell class="whitespace-normal">
              <div class="flex flex-wrap items-center gap-2">
                <span>{{ text.listLabel(change.key) }}</span>
                <CommonBadge
                  v-if="change.safety"
                  variant="destructive"
                  :data-testid="`settings.import.safety.${id(change)}`"
                  >{{ t('settings.import.preview.safety') }}</CommonBadge
                >
              </div>
              <span v-if="change.path" class="text-text-2 font-mono text-xs" translate="no">{{
                visibleControls(change.path)
              }}</span>
            </CommonTableCell>
            <CommonTableCell class="font-mono text-xs break-all whitespace-pre-wrap" translate="no">{{
              shown(change.key, change.before)
            }}</CommonTableCell>
            <CommonTableCell class="font-mono text-xs break-all whitespace-pre-wrap" translate="no">{{
              shown(change.key, change.after)
            }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
      <section v-if="skipped.length > 0" class="flex flex-col gap-1" data-testid="settings.import.skipped">
        <h3 class="text-sm font-medium">{{ t('settings.import.preview.skippedTitle') }}</h3>
        <p class="text-text-2 text-xs">{{ t('settings.import.preview.skippedHint') }}</p>
        <ul class="list-disc ps-5 text-sm">
          <li v-for="key in skipped" :key="key" :data-testid="`settings.import.skipped.${key}`">
            {{ text.listLabel(key) }}
          </li>
        </ul>
      </section>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="settings.import.cancel" @click="emit('cancel')">{{
          t('settings.import.preview.cancel')
        }}</CommonButton>
        <CommonButton data-testid="settings.import.apply" @click="emit('apply')">{{
          t('settings.import.preview.apply', { count: changes.length }, changes.length)
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
