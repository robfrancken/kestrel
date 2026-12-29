<script setup lang="ts">
import {
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  CSV_ENCODINGS,
  type ImportWizard,
  type PreviewChoices,
} from '#app/applets/database/features/transfer/composables/import-wizard';

// Step 2: what the core detected (encoding, delimiter, header), each one overridable, and the first rows.
const props = defineProps<{ wizard: ImportWizard }>();
const { preview, previewChoices } = props.wizard;
const { t, locale } = useI18n();
const n = (value: number): string => new Intl.NumberFormat(locale.value).format(value);

const ENCODINGS: PreviewChoices['encoding'][] = ['auto', ...CSV_ENCODINGS];
const DELIMITERS = [
  { value: 'auto', key: 'auto' },
  { value: ',', key: 'comma' },
  { value: ';', key: 'semicolon' },
  { value: '\t', key: 'tab' },
  { value: '|', key: 'pipe' },
];
const SHOWN_ROWS = 20;

function choose(patch: Partial<PreviewChoices>): void {
  previewChoices.value = { ...previewChoices.value, ...patch };
  void props.wizard.refreshPreview();
}

const encoding = computed({
  get: () => previewChoices.value.encoding,
  set: (v: string) => choose({ encoding: ENCODINGS.find((e) => e === v) ?? 'auto' }),
});
const delimiter = computed({
  get: () => previewChoices.value.delimiter,
  set: (v: string) => choose({ delimiter: v }),
});
const header = computed({
  get: () => previewChoices.value.header,
  set: (v: string) => choose({ header: v === 'yes' ? 'yes' : v === 'no' ? 'no' : 'auto' }),
});

/** The detected encoding by the name the select gives it; the core's own word only for one the select doesn't list. */
const encodingName = (value: string): string => {
  const known = ENCODINGS.find((e) => e === value && e !== 'auto');
  return known ? t(`transfer.encoding.${known}`) : value;
};
const delimiterName = (value: string): string =>
  t(`transfer.delimiter.${DELIMITERS.find((d) => d.value === value)?.key ?? 'comma'}`);
const rows = computed(() => preview.value?.sample.slice(0, SHOWN_ROWS) ?? []);
</script>

<template>
  <div class="grid gap-3" data-testid="transfer.import.preview">
    <div class="grid grid-cols-3 gap-3">
      <div class="grid gap-1">
        <CommonLabel for="transfer-import-encoding">{{ t('transfer.import.encoding') }}</CommonLabel>
        <CommonNativeSelect
          id="transfer-import-encoding"
          v-model="encoding"
          size="form"
          class="w-full"
          data-testid="transfer.import.encoding"
        >
          <CommonNativeSelectOption v-for="e in ENCODINGS" :key="e" :value="e">{{
            t(`transfer.encoding.${e}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
      <div class="grid gap-1">
        <CommonLabel for="transfer-import-delimiter">{{ t('transfer.import.delimiter') }}</CommonLabel>
        <CommonNativeSelect
          id="transfer-import-delimiter"
          v-model="delimiter"
          size="form"
          class="w-full"
          data-testid="transfer.import.delimiter"
        >
          <CommonNativeSelectOption v-for="d in DELIMITERS" :key="d.key" :value="d.value">{{
            t(`transfer.delimiter.${d.key}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
      <div class="grid gap-1">
        <CommonLabel for="transfer-import-header">{{ t('transfer.import.header') }}</CommonLabel>
        <CommonNativeSelect
          id="transfer-import-header"
          v-model="header"
          size="form"
          class="w-full"
          data-testid="transfer.import.header"
        >
          <CommonNativeSelectOption value="auto">{{
            t('transfer.import.headerAuto')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption value="yes">{{
            t('transfer.import.headerYes')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption value="no">{{ t('transfer.import.headerNo') }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
    </div>
    <template v-if="preview">
      <p class="text-xs text-muted-foreground" data-testid="transfer.import.detected">
        {{
          t('transfer.import.detected', {
            encoding: encodingName(preview.encoding),
            delimiter: delimiterName(preview.delimiter),
            header: preview.header ? t('transfer.import.headerYes') : t('transfer.import.headerNo'),
          })
        }}
        <span v-if="preview.rowEstimate !== null" data-testid="transfer.import.estimate">
          {{ t('transfer.import.estimate', { rows: n(preview.rowEstimate) }) }}</span
        >
      </p>
      <div class="max-h-64 overflow-auto rounded-md border">
        <CommonTable class="text-xs">
          <CommonTableHeader>
            <CommonTableRow data-testid="transfer.import.sample.head">
              <CommonTableHead v-for="(column, i) in preview.columns" :key="i">{{ column }}</CommonTableHead>
            </CommonTableRow>
          </CommonTableHeader>
          <CommonTableBody>
            <CommonTableRow v-for="(row, r) in rows" :key="r" data-testid="transfer.import.sample.row">
              <CommonTableCell v-for="(cell, c) in row" :key="c" class="font-mono">{{
                cell
              }}</CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
      </div>
    </template>
  </div>
</template>
