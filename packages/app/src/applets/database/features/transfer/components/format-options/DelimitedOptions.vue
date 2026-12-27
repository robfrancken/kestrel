<script setup lang="ts">
import {
  CommonSwitch,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  DELIMITERS,
  type DelimitedState,
} from '#app/applets/database/features/transfer/composables/export-options';

// CSV and TSV: delimiter, quote, escape, header, NULL text, line endings and the BOM Excel wants.
const model = defineModel<DelimitedState>({ required: true });
const { t } = useI18n();

const DELIMITER_KEYS: Record<(typeof DELIMITERS)[number], string> = {
  ',': 'comma',
  ';': 'semicolon',
  '\t': 'tab',
  '|': 'pipe',
};

function set<K extends keyof DelimitedState>(key: K, value: DelimitedState[K]): void {
  model.value = { ...model.value, [key]: value };
}

const delimiter = computed({ get: () => model.value.delimiter, set: (v: string) => set('delimiter', v) });
const lineEnding = computed({
  get: () => model.value.lineEnding,
  set: (v: string) => set('lineEnding', v === 'crlf' ? 'crlf' : 'lf'),
});
</script>

<template>
  <div class="grid grid-cols-2 gap-3" data-testid="transfer.export.csv">
    <div class="grid gap-1">
      <CommonLabel for="transfer-export-delimiter">{{ t('transfer.export.csv.delimiter') }}</CommonLabel>
      <CommonNativeSelect
        id="transfer-export-delimiter"
        v-model="delimiter"
        size="form"
        class="w-full"
        data-testid="transfer.export.csv.delimiter"
      >
        <CommonNativeSelectOption v-for="d in DELIMITERS" :key="d" :value="d">{{
          t(`transfer.delimiter.${DELIMITER_KEYS[d]}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="transfer-export-line-ending">{{ t('transfer.export.csv.lineEnding') }}</CommonLabel>
      <CommonNativeSelect
        id="transfer-export-line-ending"
        v-model="lineEnding"
        size="form"
        class="w-full"
        data-testid="transfer.export.csv.lineEnding"
      >
        <CommonNativeSelectOption value="lf">{{ t('transfer.export.csv.lf') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption value="crlf">{{ t('transfer.export.csv.crlf') }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="transfer-export-quote">{{ t('transfer.export.csv.quote') }}</CommonLabel>
      <CommonInput
        id="transfer-export-quote"
        size="form"
        maxlength="1"
        :model-value="model.quote"
        data-testid="transfer.export.csv.quote"
        @update:model-value="(v) => set('quote', String(v))"
      />
    </div>
    <div class="grid gap-1">
      <CommonLabel for="transfer-export-escape">{{ t('transfer.export.csv.escape') }}</CommonLabel>
      <CommonInput
        id="transfer-export-escape"
        size="form"
        maxlength="1"
        :model-value="model.escape"
        data-testid="transfer.export.csv.escape"
        @update:model-value="(v) => set('escape', String(v))"
      />
    </div>
    <div class="col-span-2 grid gap-1">
      <CommonLabel for="transfer-export-null">{{ t('transfer.export.csv.nullText') }}</CommonLabel>
      <CommonInput
        id="transfer-export-null"
        size="form"
        :model-value="model.nullText"
        :placeholder="t('transfer.export.csv.nullPlaceholder')"
        data-testid="transfer.export.csv.nullText"
        @update:model-value="(v) => set('nullText', String(v))"
      />
    </div>
    <div class="flex items-center gap-2">
      <CommonSwitch
        id="transfer-export-header"
        :model-value="model.header"
        data-testid="transfer.export.csv.header"
        @update:model-value="(v: boolean) => set('header', v)"
      />
      <CommonLabel for="transfer-export-header">{{ t('transfer.export.csv.header') }}</CommonLabel>
    </div>
    <div class="flex items-center gap-2">
      <CommonSwitch
        id="transfer-export-bom"
        :model-value="model.bom"
        data-testid="transfer.export.csv.bom"
        @update:model-value="(v: boolean) => set('bom', v)"
      />
      <CommonLabel for="transfer-export-bom">{{ t('transfer.export.csv.bom') }}</CommonLabel>
    </div>
  </div>
</template>
